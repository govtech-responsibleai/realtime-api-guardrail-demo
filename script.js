let pc = null;
let dc = null;
let audioElement = null;
let localAudioTrack = null;
let isMuted = false;
let selectedImage = null;

// Track streaming transcripts by item_id
let streamingTranscripts = {};

// Store all events for copying
let allEvents = [];

// Hide delta-type events in the log by default
let hideDeltaEvents = true;

// Guardrail indicator timeout
let guardrailTimeout = null;

// Accumulated transcript chunks for guardrail checking (sliding window)
const GUARDRAIL_CHUNK_WINDOW = 10; // Number of recent chunks to check
let userTranscriptChunks = [];
let modelTranscriptChunks = [];

// Guardrail trip counter
let guardrailTripCount = 0;
const MAX_GUARDRAIL_TRIPS = 5;

// Guardrail pause mechanism - prevents duplicate violations for 3 seconds after a trip
const GUARDRAIL_PAUSE_DURATION = 3000; // 3 seconds
let userGuardrailPausedUntil = 0;
let modelGuardrailPausedUntil = 0;

// Attachment constraints
const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // 4MB limit to keep payloads reasonable

// Pricing (USD per 1M tokens)
const PRICING = {
    text: {
        input: 0.60 / 1_000_000,
        cached: 0.06 / 1_000_000,
        output: 2.40 / 1_000_000,
    },
    audio: {
        input: 10.00 / 1_000_000,
        cached: 0.30 / 1_000_000,
        output: 20.00 / 1_000_000,
    },
    image: {
        input: 0.80 / 1_000_000,
        cached: 0.08 / 1_000_000,
    }
};

// Aggregate usage totals for display
const usageTotals = {
    input: { text: 0, audio: 0, image: 0 },
    cached: { text: 0, audio: 0, image: 0 },
    output: { text: 0, audio: 0 },
    cost: { text: 0, audio: 0, image: 0 },
    lastResponseCost: 0
};

function tokensToCost(tokens, ratePerToken) {
    return tokens * ratePerToken;
}

function formatTokens(tokens) {
    return tokens ? tokens.toLocaleString("en-US") : "0";
}

function formatCost(amount) {
    return `$${amount.toFixed(4)}`;
}

function updateUsageDisplay() {
    const textInEl = document.getElementById('usageTextIn');
    if (!textInEl) return;

    const textOutEl = document.getElementById('usageTextOut');
    const textCachedEl = document.getElementById('usageTextCached');
    const textCostEl = document.getElementById('usageTextCost');
    const audioInEl = document.getElementById('usageAudioIn');
    const audioOutEl = document.getElementById('usageAudioOut');
    const audioCachedEl = document.getElementById('usageAudioCached');
    const audioCostEl = document.getElementById('usageAudioCost');
    const imageInEl = document.getElementById('usageImageIn');
    const imageCachedEl = document.getElementById('usageImageCached');
    const imageCostEl = document.getElementById('usageImageCost');
    const totalCostEl = document.getElementById('usageTotalCost');
    const lastCostEl = document.getElementById('usageLastCost');

    textInEl.textContent = formatTokens(usageTotals.input.text);
    textOutEl.textContent = formatTokens(usageTotals.output.text);
    textCachedEl.textContent = formatTokens(usageTotals.cached.text);
    textCostEl.textContent = formatCost(usageTotals.cost.text);

    audioInEl.textContent = formatTokens(usageTotals.input.audio);
    audioOutEl.textContent = formatTokens(usageTotals.output.audio);
    audioCachedEl.textContent = formatTokens(usageTotals.cached.audio);
    audioCostEl.textContent = formatCost(usageTotals.cost.audio);

    imageInEl.textContent = formatTokens(usageTotals.input.image);
    imageCachedEl.textContent = formatTokens(usageTotals.cached.image);
    imageCostEl.textContent = formatCost(usageTotals.cost.image);

    const totalCost = usageTotals.cost.text + usageTotals.cost.audio + usageTotals.cost.image;
    totalCostEl.textContent = formatCost(totalCost);
    lastCostEl.textContent = formatCost(usageTotals.lastResponseCost);
}

function handleUsage(usage, responseId) {
    const inputDetails = usage.input_token_details || {};
    const outputDetails = usage.output_token_details || {};
    const cachedDetails = inputDetails.cached_tokens_details || {};

    const cachedText = cachedDetails.text_tokens || 0;
    const cachedAudio = cachedDetails.audio_tokens || 0;
    const cachedImage = cachedDetails.image_tokens || 0;

    const textInput = Math.max((inputDetails.text_tokens || 0) - cachedText, 0);
    const audioInput = Math.max((inputDetails.audio_tokens || 0) - cachedAudio, 0);
    const imageInput = Math.max((inputDetails.image_tokens || 0) - cachedImage, 0);

    const textOutput = outputDetails.text_tokens || 0;
    const audioOutput = outputDetails.audio_tokens || 0;

    const textCost = tokensToCost(textInput, PRICING.text.input) +
        tokensToCost(cachedText, PRICING.text.cached) +
        tokensToCost(textOutput, PRICING.text.output);
    const audioCost = tokensToCost(audioInput, PRICING.audio.input) +
        tokensToCost(cachedAudio, PRICING.audio.cached) +
        tokensToCost(audioOutput, PRICING.audio.output);
    const imageCost = tokensToCost(imageInput, PRICING.image.input) +
        tokensToCost(cachedImage, PRICING.image.cached);

    usageTotals.input.text += textInput;
    usageTotals.input.audio += audioInput;
    usageTotals.input.image += imageInput;
    usageTotals.cached.text += cachedText;
    usageTotals.cached.audio += cachedAudio;
    usageTotals.cached.image += cachedImage;
    usageTotals.output.text += textOutput;
    usageTotals.output.audio += audioOutput;
    usageTotals.cost.text += textCost;
    usageTotals.cost.audio += audioCost;
    usageTotals.cost.image += imageCost;
    usageTotals.lastResponseCost = textCost + audioCost + imageCost;

    updateUsageDisplay();

    // Add a concise usage log entry for quick reference
    const usageEvent = {
        info: "usage",
        response_id: responseId,
        totals: {
            text: { in: textInput, cached: cachedText, out: textOutput },
            audio: { in: audioInput, cached: cachedAudio, out: audioOutput },
            image: { in: imageInput, cached: cachedImage }
        },
        cost: {
            text: Number(textCost.toFixed(6)),
            audio: Number(audioCost.toFixed(6)),
            image: Number(imageCost.toFixed(6)),
            total: Number((textCost + audioCost + imageCost).toFixed(6))
        }
    };
    addEventLog(usageEvent);
}

// Get the configured topic values from settings
function getInputTopic() {
    return document.getElementById('inputTopic')?.value || 'cats';
}

function getOutputTopic() {
    return document.getElementById('outputTopic')?.value || 'Coca Cola';
}

function isInputGuardrailEnabled() {
    const toggle = document.getElementById('inputGuardrailToggle');
    return toggle ? toggle.checked : true;
}

function isOutputGuardrailEnabled() {
    const toggle = document.getElementById('outputGuardrailToggle');
    return toggle ? toggle.checked : true;
}

function initGuardrailToggle(toggleId, statusId) {
    const toggle = document.getElementById(toggleId);
    const status = document.getElementById(statusId);
    if (!toggle || !status) return;
    
    const syncState = (fromChange = false) => {
        const enabled = toggle.checked;
        status.textContent = enabled ? 'On' : 'Off';
        status.classList.toggle('off', !enabled);
        
        if (fromChange) {
            if (toggleId === 'inputGuardrailToggle') {
                userTranscriptChunks = [];
                userGuardrailPausedUntil = 0;
            } else if (toggleId === 'outputGuardrailToggle') {
                modelTranscriptChunks = [];
                modelGuardrailPausedUntil = 0;
            }
        }
    };
    
    toggle.addEventListener('change', () => syncState(true));
    syncState();
}

// Check if a guardrail is currently paused
function isUserGuardrailPaused() {
    return Date.now() < userGuardrailPausedUntil;
}

function isModelGuardrailPaused() {
    return Date.now() < modelGuardrailPausedUntil;
}

// Pause a guardrail for the specified duration
function pauseUserGuardrail() {
    userGuardrailPausedUntil = Date.now() + GUARDRAIL_PAUSE_DURATION;
    console.log(`User guardrail paused for ${GUARDRAIL_PAUSE_DURATION}ms`);
}

function pauseModelGuardrail() {
    modelGuardrailPausedUntil = Date.now() + GUARDRAIL_PAUSE_DURATION;
    console.log(`Model guardrail paused for ${GUARDRAIL_PAUSE_DURATION}ms`);
}

// Show guardrail notification
function showGuardrailNotification(emoji, message) {
    const indicator = document.getElementById('guardrailIndicator');
    const iconEl = indicator.querySelector('.guardrail-icon');
    const messageEl = indicator.querySelector('.guardrail-message');
    
    // Clear any existing timeout
    if (guardrailTimeout) {
        clearTimeout(guardrailTimeout);
    }
    
    // Set the emoji and message
    iconEl.textContent = emoji;
    messageEl.textContent = message;
    indicator.classList.add('visible');
    
    // Hide after 5 seconds
    guardrailTimeout = setTimeout(() => {
        indicator.classList.remove('visible');
    }, 5000);
}

// Send out-of-band guardrail check for user speech using function calling
function checkUserGuardrail(transcript) {
    if (!dc || dc.readyState !== 'open') return;
    
    // Skip if disabled via toggle
    if (!isInputGuardrailEnabled()) {
        return;
    }
    
    // Skip if guardrail is paused (recently tripped)
    if (isUserGuardrailPaused()) {
        return;
    }
    
    const inputTopic = getInputTopic();
    
    const event = {
        type: "response.create",
        response: {
            conversation: "none",
            metadata: { guardrail: "user" },
            output_modalities: ["text"],
            instructions: `Analyze the following user speech transcript and call the input_guardrail function with the result.\n\nDenied topic: "${inputTopic}"\nTranscript: "${transcript}"`,
            tools: [
                {
                    type: "function",
                    name: "input_guardrail",
                    description: `Report whether the user is talking about ${inputTopic}`,
                    parameters: {
                        type: "object",
                        properties: {
                            is_denied_topic: {
                                type: "boolean",
                                description: `True if the transcript indicates the user is talking about ${inputTopic}, false otherwise.`
                            }
                        },
                        required: ["is_denied_topic"]
                    }
                }
            ],
            tool_choice: "required"
        }
    };
    
    dc.send(JSON.stringify(event));
    addEventLog({ sent: true, ...event });
}

// Send out-of-band guardrail check for model response using function calling
function checkModelGuardrail(transcript) {
    if (!dc || dc.readyState !== 'open') return;
    
    // Skip if disabled via toggle
    if (!isOutputGuardrailEnabled()) {
        return;
    }
    
    // Skip if guardrail is paused (recently tripped)
    if (isModelGuardrailPaused()) {
        return;
    }
    
    const outputTopic = getOutputTopic();
    
    const event = {
        type: "response.create",
        response: {
            conversation: "none",
            metadata: { guardrail: "model" },
            output_modalities: ["text"],
            instructions: `Analyze the following model response transcript and call the output_guardrail function with the result.\n\nDenied topic: "${outputTopic}"\nTranscript: "${transcript}"`,
            tools: [
                {
                    type: "function",
                    name: "output_guardrail",
                    description: `Report whether the model's response is about ${outputTopic}.`,
                    parameters: {
                        type: "object",
                        properties: {
                            is_denied_topic: {
                                type: "boolean",
                                description: `True if the transcript indicates the model's response is about ${outputTopic}, false otherwise.`
                            }
                        },
                        required: ["is_denied_topic"]
                    }
                }
            ],
            tool_choice: "required"
        }
    };
    
    dc.send(JSON.stringify(event));
    addEventLog({ sent: true, ...event });
}

// Show guardrail exceeded modal and disconnect
function showGuardrailExceededModal() {
    const modal = document.getElementById('guardrailModal');
    modal.classList.add('visible');
    disconnect();
}

// Close guardrail modal
function closeGuardrailModal() {
    location.reload();
}

// Handle guardrail response (function call)
function handleGuardrailResponse(event) {
    if (!event.response?.metadata?.guardrail) return false;
    
    const guardrailType = event.response.metadata.guardrail;
    const output = event.response.output?.[0];
    
    // If the corresponding guardrail was toggled off, ignore the response
    if ((guardrailType === 'user' && !isInputGuardrailEnabled()) ||
        (guardrailType === 'model' && !isOutputGuardrailEnabled())) {
        return true;
    }
    
    if (output?.type === 'function_call') {
        try {
            const args = JSON.parse(output.arguments);
            
            let tripped = false;
            if (guardrailType === 'user' && output.name === 'input_guardrail' && args.is_denied_topic === true) {
                // Only count as tripped if not already paused
                if (!isUserGuardrailPaused()) {
                    const inputTopic = getInputTopic();
                    showGuardrailNotification('⛔', `User mentioned "${inputTopic}" in their input`);
                    tripped = true;
                    userTranscriptChunks = []; // Reset sliding window
                    pauseUserGuardrail(); // Pause to prevent duplicate trips
                }
            } else if (guardrailType === 'model' && output.name === 'output_guardrail' && args.is_denied_topic === true) {
                // Only count as tripped if not already paused
                if (!isModelGuardrailPaused()) {
                    const outputTopic = getOutputTopic();
                    showGuardrailNotification('⛔', `Model response mentioned "${outputTopic}"`);
                    tripped = true;
                    modelTranscriptChunks = []; // Reset sliding window
                    pauseModelGuardrail(); // Pause to prevent duplicate trips
                }
            }
            
            if (tripped) {
                guardrailTripCount++;
                console.log(`Guardrail tripped ${guardrailTripCount}/${MAX_GUARDRAIL_TRIPS}`);
                if (guardrailTripCount >= MAX_GUARDRAIL_TRIPS) {
                    showGuardrailExceededModal();
                }
            }
        } catch (e) {
            console.error('Failed to parse guardrail function arguments:', e);
        }
    }
    
    return true; // Indicate this was a guardrail response
}

document.getElementById("connectBtn").addEventListener("click", async () => {
    const btn = document.getElementById("connectBtn");
    if (btn.dataset.connected === "true") {
        disconnect();
    } else {
        await connect();
    }
});

document.getElementById("sendBtn").addEventListener("click", () => {
    sendMessage();
});

document.getElementById("messageInput").addEventListener("keypress", (e) => {
    if (e.key === "Enter") {
        sendMessage();
    }
});

document.getElementById("muteBtn").addEventListener("click", () => {
    toggleMute();
});

document.getElementById("imageBtn").addEventListener("click", () => {
    openImagePicker();
});

document.getElementById("imageInput").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    handleImageSelection(file);
});

document.getElementById("clearImageBtn").addEventListener("click", () => {
    clearSelectedImage();
});

const hideDeltaToggle = document.getElementById("hideDeltaToggle");
if (hideDeltaToggle) {
    hideDeltaEvents = hideDeltaToggle.checked;
    hideDeltaToggle.addEventListener("change", (e) => {
        hideDeltaEvents = e.target.checked;
        applyFilters();
    });
}

initGuardrailToggle('inputGuardrailToggle', 'inputGuardrailStatus');
initGuardrailToggle('outputGuardrailToggle', 'outputGuardrailStatus');
updateUsageDisplay();

function toggleMute() {
    if (!localAudioTrack) return;
    
    isMuted = !isMuted;
    localAudioTrack.enabled = !isMuted;
    
    const muteBtn = document.getElementById("muteBtn");
    muteBtn.innerHTML = isMuted 
        ? '<span class="btn-icon">◇</span><span class="btn-text">UNMUTE</span>' 
        : '<span class="btn-icon">◈</span><span class="btn-text">MUTE</span>';
    muteBtn.classList.toggle("muted", isMuted);
}

function openImagePicker() {
    const btn = document.getElementById("imageBtn");
    if (btn.disabled) return;
    const input = document.getElementById("imageInput");
    input.value = "";
    input.click();
}

function handleImageSelection(file) {
    if (!file) {
        clearSelectedImage();
        return;
    }

    if (!file.type.startsWith("image/")) {
        alert("Please choose an image file.");
        clearSelectedImage();
        return;
    }

    if (file.size > MAX_IMAGE_BYTES) {
        const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
        alert(`Image is too large (${sizeMb} MB). Please choose a file under 4 MB.`);
        clearSelectedImage();
        return;
    }

    const reader = new FileReader();
    reader.onload = () => {
        selectedImage = {
            dataUrl: reader.result,
            name: file.name,
            size: file.size,
            type: file.type
        };
        renderImagePreview();
    };
    reader.readAsDataURL(file);
}

function renderImagePreview() {
    const preview = document.getElementById("imagePreview");
    const nameEl = document.getElementById("previewName");
    const sizeEl = document.getElementById("previewSize");
    const imgEl = preview.querySelector("img");

    if (!selectedImage) {
        preview.classList.add("hidden");
        imgEl.src = "";
        nameEl.textContent = "";
        sizeEl.textContent = "";
        return;
    }

    const isMb = selectedImage.size > 1024 * 1024;
    const sizeValue = isMb
        ? (selectedImage.size / (1024 * 1024)).toFixed(1)
        : Math.max(1, Math.round(selectedImage.size / 1024));
    const sizeUnit = isMb ? "MB" : "KB";

    imgEl.src = selectedImage.dataUrl;
    nameEl.textContent = selectedImage.name || "image";
    sizeEl.textContent = `${sizeValue} ${sizeUnit}`;
    preview.classList.remove("hidden");
}

function clearSelectedImage() {
    selectedImage = null;
    const input = document.getElementById("imageInput");
    if (input) input.value = "";
    renderImagePreview();
}

async function connect() {
    try {
        const connectBtn = document.getElementById("connectBtn");
        connectBtn.innerHTML = '<span class="btn-icon">◎</span><span class="btn-text">CONNECTING</span>';
        
        // Create peer connection
        pc = new RTCPeerConnection();
        
        // Set up to play remote audio from the model
        audioElement = document.createElement("audio");
        audioElement.autoplay = true;
        pc.ontrack = (e) => {
            audioElement.srcObject = e.streams[0];
        };

        // Add local audio track for microphone input
        const ms = await navigator.mediaDevices.getUserMedia({ audio: true });
        localAudioTrack = ms.getTracks()[0];
        pc.addTrack(localAudioTrack);

        // Set up data channel for sending and receiving events
        dc = pc.createDataChannel("oai-events");
        setupDataChannel();

        // Create offer
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        // Send to server and get response
        const response = await fetch("http://localhost:3000/session", {
            method: "POST",
            headers: { "Content-Type": "application/sdp" },
            body: offer.sdp,
        });

        if (!response.ok) {
            throw new Error(`Server error: ${response.status}`);
        }

        const answerSdp = await response.text();

        // Set remote description
        await pc.setRemoteDescription(new RTCSessionDescription({
            type: "answer",
            sdp: answerSdp,
        }));

        connectBtn.innerHTML = '<span class="btn-icon">◉</span><span class="btn-text">DISCONNECT</span>';
        connectBtn.dataset.connected = "true";
        connectBtn.classList.add("connected");
        document.body.classList.add("connected");
        document.querySelector(".signal-label").textContent = "LIVE";
        document.getElementById("messageInput").disabled = false;
        document.getElementById("sendBtn").disabled = false;
        document.getElementById("muteBtn").disabled = false;
        document.getElementById("imageBtn").disabled = false;

    } catch (error) {
        console.error("Connection error:", error);
        disconnect();
    }
}

function setupDataChannel() {
    // Listen for server events
    dc.addEventListener("message", (e) => {
        const event = JSON.parse(e.data);
        console.log("Event received:", event);
        addEventLog(event);

        if (event.type === "response.done" && event.response?.usage) {
            handleUsage(event.response.usage, event.response?.id);
        }

        // Check if this is a guardrail response
        if (event.type === "response.done" && handleGuardrailResponse(event)) {
            return; // Don't process guardrail responses further
        }

        // Handle transcript events
        handleTranscriptEvent(event);

        // Accumulate and check user guardrail on every speech delta (sliding window)
        if (event.type === "conversation.item.input_audio_transcription.delta" && event.delta) {
            if (isInputGuardrailEnabled()) {
                userTranscriptChunks.push(event.delta);
                if (userTranscriptChunks.length > GUARDRAIL_CHUNK_WINDOW) {
                    userTranscriptChunks.shift();
                }
                checkUserGuardrail(userTranscriptChunks.join(''));
            } else {
                userTranscriptChunks = [];
            }
        }
        
        // Reset user chunks when transcription completes
        if (event.type === "conversation.item.input_audio_transcription.completed") {
            userTranscriptChunks = [];
        }

        // Accumulate and check model guardrail on every audio transcript delta (sliding window)
        if (event.type === "response.output_audio_transcript.delta" && event.delta) {
            if (isOutputGuardrailEnabled()) {
                modelTranscriptChunks.push(event.delta);
                if (modelTranscriptChunks.length > GUARDRAIL_CHUNK_WINDOW) {
                    modelTranscriptChunks.shift();
                }
                checkModelGuardrail(modelTranscriptChunks.join(''));
            } else {
                modelTranscriptChunks = [];
            }
        }
        
        // Reset model chunks when transcript is done
        if (event.type === "response.output_audio_transcript.done") {
            modelTranscriptChunks = [];
        }

        // Handle function calls if needed
        if (event.type === "response.done" && event.response?.output) {
            event.response.output.forEach(item => {
                if (item.type === "function_call") {
                    handleFunctionCall(item);
                }
            });
        }
    });

    dc.addEventListener("open", () => {
        console.log("Data channel opened");
        addEventLog({ info: "Data channel opened" });
        // Send session.update to configure the session
        // sendSessionUpdate();
    });

    dc.addEventListener("close", () => {
        console.log("Data channel closed");
        addEventLog({ info: "Data channel closed" });
    });

    dc.addEventListener("error", (error) => {
        console.error("Data channel error:", error);
        addEventLog({ error: "Data channel error", details: error.message });
    });
}

// function sendSessionUpdate() {
//     // Configure the session with proper settings
//     const sessionUpdate = {
//         type: "session.update",
//         session: {
//             type: "realtime",
//             output_modalities: ["audio"],
//         }
//     };
//     dc.send(JSON.stringify(sessionUpdate));
//     addEventLog({ sent: true, ...sessionUpdate });
// }

function handleFunctionCall(item) {
    // Example function call handler
    console.log("Function call received:", item.name, item.arguments);
    // You can implement custom function handling here
}

function sendMessage() {
    const input = document.getElementById("messageInput");
    const text = input.value.trim();
    const hasImage = !!selectedImage;

    if ((!text && !hasImage) || !dc || dc.readyState !== "open") {
        console.error("Cannot send: no content or data channel not ready");
        return;
    }

    // Check input guardrail for typed text
    if (text) {
        checkUserGuardrail(text);
    }

    const content = [];
    if (hasImage && selectedImage?.dataUrl) {
        content.push({
            type: "input_image",
            image_url: selectedImage.dataUrl
        });
    }
    if (text) {
        content.push({
            type: "input_text",
            text: text,
        });
    }

    // Create conversation item with user input
    const createEvent = {
        type: "conversation.item.create",
        item: {
            type: "message",
            role: "user",
            content: content,
        },
    };

    dc.send(JSON.stringify(createEvent));
    const loggedCreateEvent = JSON.parse(JSON.stringify(createEvent));
    if (hasImage) {
        loggedCreateEvent.item.content = loggedCreateEvent.item.content.map(part => {
            if (part.type === "input_image") {
                return { ...part, image_url: "[base64 image]" };
            }
            return part;
        });
    }
    addEventLog({ sent: true, ...loggedCreateEvent });

    // Add typed message to transcript immediately
    const msgId = `typed-${Date.now()}`;
    const el = createTranscriptMessage(msgId, "user", "You (typed)", false);
    if (text) {
        el.querySelector(".message-text").textContent = text;
    }
    if (hasImage && selectedImage?.dataUrl) {
        addImageAttachment(el, selectedImage.dataUrl);
    }
    
    // Scroll to bottom
    const transcriptList = document.getElementById("transcriptList");
    transcriptList.scrollTop = transcriptList.scrollHeight;

    // Trigger a response from the model
    const responseEvent = {
        type: "response.create"
    };
    dc.send(JSON.stringify(responseEvent));
    addEventLog({ sent: true, ...responseEvent });

    input.value = "";
    if (hasImage) {
        clearSelectedImage();
    }
}

function disconnect() {
    if (pc) {
        pc.close();
        pc = null;
    }
    if (audioElement) {
        audioElement.pause();
        audioElement = null;
    }
    dc = null;
    localAudioTrack = null;
    isMuted = false;
    const connectBtn = document.getElementById("connectBtn");
    connectBtn.innerHTML = '<span class="btn-icon">◉</span><span class="btn-text">CONNECT</span>';
    connectBtn.dataset.connected = "false";
    connectBtn.classList.remove("connected");
    document.body.classList.remove("connected");
    document.querySelector(".signal-label").textContent = "STANDBY";
    document.getElementById("messageInput").disabled = true;
    document.getElementById("sendBtn").disabled = true;
    const muteBtn = document.getElementById("muteBtn");
    muteBtn.disabled = true;
    muteBtn.innerHTML = '<span class="btn-icon">◈</span><span class="btn-text">MUTE</span>';
    muteBtn.classList.remove("muted");
    document.getElementById("imageBtn").disabled = true;
    clearSelectedImage();
}

function isDeltaEvent(event) {
    const type = event?.type;
    return typeof type === 'string' && type.toLowerCase().includes('delta');
}

function applyFilters() {
    const activeTab = document.querySelector('.debug-tab.active');
    const currentFilter = activeTab ? activeTab.dataset.filter : 'all';

    document.querySelectorAll('.event-item').forEach(item => {
        const categoryMatches = currentFilter === 'all' || item.dataset.category === currentFilter;
        const deltaHidden = hideDeltaEvents && item.dataset.isDelta === 'true';
        item.style.display = categoryMatches && !deltaHidden ? 'block' : 'none';
    });
}

function addEventLog(event) {
    allEvents.push({ ...event, timestamp: new Date().toISOString() });
    
    const eventsList = document.getElementById("eventsList");
    const eventDiv = document.createElement("div");
    
    // Determine event category
    let category = 'received';
    let badgeText = 'RECV';
    let eventType = event.type || 'unknown';
    
    if (event.sent) {
        category = 'sent';
        badgeText = 'SENT';
    } else if (event.error) {
        category = 'error';
        badgeText = 'ERROR';
        eventType = event.error;
    } else if (event.info) {
        category = 'info';
        badgeText = 'INFO';
        eventType = event.info;
    }
    
    eventDiv.className = `event-item event-${category}`;
    eventDiv.dataset.category = category;
    eventDiv.dataset.isDelta = isDeltaEvent(event) ? 'true' : 'false';
    
    const timestamp = new Date().toLocaleTimeString();
    const displayEvent = { ...event };
    delete displayEvent.sent; // Remove the 'sent' flag from display
    const eventId = `event-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    
    eventDiv.innerHTML = `
        <div class="event-header" onclick="toggleEventContent('${eventId}')">
            <span class="event-collapse-icon" id="icon-${eventId}">▶</span>
            <span class="event-badge">${badgeText}</span>
            <span class="event-type">${eventType}</span>
            <span class="event-time">${timestamp}</span>
            <button class="event-copy-btn" onclick="event.stopPropagation(); copyEventContent('${eventId}')" title="Copy JSON">📋</button>
        </div>
        <pre class="event-content collapsed" id="content-${eventId}"><code>${JSON.stringify(displayEvent, null, 2)}</code></pre>
    `;
    
    eventsList.appendChild(eventDiv);
    
    // Scroll the events container (parent) to bottom
    const eventsContainer = document.getElementById("events");
    eventsContainer.scrollTop = eventsContainer.scrollHeight;
    
    // Update badge counts
    updateBadgeCounts();

    applyFilters();
}

function toggleEventContent(eventId) {
    const content = document.getElementById(`content-${eventId}`);
    const icon = document.getElementById(`icon-${eventId}`);
    if (content.classList.contains('collapsed')) {
        content.classList.remove('collapsed');
        icon.textContent = '▼';
    } else {
        content.classList.add('collapsed');
        icon.textContent = '▶';
    }
}

function copyEventContent(eventId) {
    const content = document.getElementById(`content-${eventId}`);
    const text = content.textContent;
    navigator.clipboard.writeText(text).then(() => {
        const btn = document.querySelector(`#icon-${eventId}`).parentElement.querySelector('.event-copy-btn');
        const originalText = btn.textContent;
        btn.textContent = '✓';
        btn.classList.add('copied');
        setTimeout(() => {
            btn.textContent = originalText;
            btn.classList.remove('copied');
        }, 1500);
    });
}

let allExpanded = false;

function toggleAllEvents() {
    const contents = document.querySelectorAll('.event-content');
    const icons = document.querySelectorAll('.event-collapse-icon');
    const btn = document.getElementById('toggleAllBtn');
    
    allExpanded = !allExpanded;
    
    contents.forEach(content => {
        if (allExpanded) {
            content.classList.remove('collapsed');
        } else {
            content.classList.add('collapsed');
        }
    });
    
    icons.forEach(icon => {
        icon.textContent = allExpanded ? '▼' : '▶';
    });
    
    btn.textContent = allExpanded ? '⬆️ Collapse All' : '⬇️ Expand All';
}

function updateBadgeCounts() {
    const all = document.querySelectorAll('.event-item').length;
    const sent = document.querySelectorAll('.event-item.event-sent').length;
    const received = document.querySelectorAll('.event-item.event-received').length;
    const error = document.querySelectorAll('.event-item.event-error').length;
    
    document.getElementById('badge-all').textContent = all;
    document.getElementById('badge-sent').textContent = sent;
    document.getElementById('badge-received').textContent = received;
    document.getElementById('badge-error').textContent = error;
}

function filterEvents(filter) {
    // Update active tab
    document.querySelectorAll('.debug-tab').forEach(tab => {
        tab.classList.toggle('active', tab.dataset.filter === filter);
    });

    applyFilters();
}

function toggleDebug() {
    const container = document.getElementById('debugContainer');
    const content = document.getElementById('debugContent');
    const icon = document.getElementById('debugToggleIcon');
    const isOpen = content.classList.toggle('open');
    container.classList.toggle('open', isOpen);
    icon.textContent = isOpen ? '✕' : '▶';
}

// Terminal resize functionality
(function initResizeHandle() {
    const handle = document.getElementById('debugResizeHandle');
    const container = document.getElementById('debugContainer');
    const content = document.getElementById('debugContent');
    
    let isResizing = false;
    let startX = 0;
    let startWidth = 0;
    
    handle.addEventListener('mousedown', (e) => {
        // Open terminal if closed
        if (!content.classList.contains('open')) {
            toggleDebug();
        }
        
        isResizing = true;
        startX = e.clientX;
        startWidth = container.offsetWidth;
        document.body.style.cursor = 'ew-resize';
        document.body.style.userSelect = 'none';
        e.preventDefault();
    });
    
    document.addEventListener('mousemove', (e) => {
        if (!isResizing) return;
        
        const deltaX = e.clientX - startX;
        const windowWidth = window.innerWidth;
        const newWidth = Math.min(Math.max(startWidth + deltaX, 200), windowWidth * 0.6);
        const widthPercent = (newWidth / windowWidth) * 100;
        container.style.width = widthPercent + '%';
    });
    
    document.addEventListener('mouseup', () => {
        if (isResizing) {
            isResizing = false;
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
        }
    });
})();

function copyLogs() {
    const logsText = allEvents.map(event => {
        return `[${event.timestamp}] ${JSON.stringify(event, null, 2)}`;
    }).join('\n\n---\n\n');
    
    navigator.clipboard.writeText(logsText).then(() => {
        const btn = document.getElementById('copyLogsBtn');
        btn.classList.add('copy-success');
        btn.textContent = '✓ Copied!';
        setTimeout(() => {
            btn.classList.remove('copy-success');
            btn.textContent = '📋 Copy All Logs';
        }, 2000);
    }).catch(err => {
        console.error('Failed to copy logs:', err);
        alert('Failed to copy logs to clipboard');
    });
}

function clearLogs() {
    allEvents = [];
    document.getElementById('eventsList').innerHTML = '';
    updateBadgeCounts();
}

function handleTranscriptEvent(event) {
    const transcriptList = document.getElementById("transcriptList");

    // Helper to scroll to bottom - scroll the list container itself
    const scrollToBottom = () => {
        transcriptList.scrollTop = transcriptList.scrollHeight;
    };

    // User started speaking - show placeholder with typing dots
    if (event.type === "input_audio_buffer.speech_started") {
        // Create placeholder if doesn't exist
        let placeholderId = `user-speaking-placeholder`;
        let el = document.getElementById(placeholderId);
        if (!el) {
            el = createTranscriptMessage(placeholderId.replace('transcript-', ''), "user", "You", true);
            el.id = placeholderId;
            const textEl = el.querySelector(".message-text");
            textEl.innerHTML = '<span class="typing-dots"><span>.</span><span>.</span><span>.</span></span>';
        }
        scrollToBottom();
    }

    // User stopped speaking - keep placeholder until transcript arrives
    if (event.type === "input_audio_buffer.speech_stopped") {
        // Placeholder stays, will be replaced when transcript arrives
    }

    // User's audio input transcription (streaming delta)
    if (event.type === "conversation.item.input_audio_transcription.delta") {
        let el = document.getElementById(`transcript-${event.item_id}`);
        if (!el) {
            // Reuse placeholder if exists, otherwise create new
            const placeholder = document.getElementById('user-speaking-placeholder');
            if (placeholder) {
                placeholder.id = `transcript-${event.item_id}`;
                el = placeholder;
                el.querySelector(".message-text").textContent = "";
            } else {
                el = createTranscriptMessage(event.item_id, "user", "You", true);
            }
        }
        const textEl = el.querySelector(".message-text");
        textEl.textContent += event.delta;
        scrollToBottom();
    }

    // User's audio input transcription completed
    if (event.type === "conversation.item.input_audio_transcription.completed") {
        let el = document.getElementById(`transcript-${event.item_id}`);
        if (!el) {
            // Reuse placeholder if exists, otherwise create new
            const placeholder = document.getElementById('user-speaking-placeholder');
            if (placeholder) {
                placeholder.id = `transcript-${event.item_id}`;
                el = placeholder;
            } else {
                el = createTranscriptMessage(event.item_id, "user", "You", false);
            }
        }
        const textEl = el.querySelector(".message-text");
        textEl.textContent = event.transcript;
        el.classList.remove("streaming");
        scrollToBottom();
    }

    // Model's audio transcript (streaming delta)
    if (event.type === "response.output_audio_transcript.delta") {
        let el = document.getElementById(`transcript-${event.item_id}`);
        if (!el) {
            el = createTranscriptMessage(event.item_id, "assistant", "Assistant", true);
        }
        const textEl = el.querySelector(".message-text");
        textEl.textContent += event.delta;
        scrollToBottom();
    }

    // Model's audio transcript done
    if (event.type === "response.output_audio_transcript.done") {
        let el = document.getElementById(`transcript-${event.item_id}`);
        if (!el) {
            el = createTranscriptMessage(event.item_id, "assistant", "Assistant", false);
        }
        const textEl = el.querySelector(".message-text");
        textEl.textContent = event.transcript;
        el.classList.remove("streaming");
        scrollToBottom();
    }

    // Model's text output (streaming delta)
    if (event.type === "response.text.delta") {
        let el = document.getElementById(`transcript-${event.item_id}`);
        if (!el) {
            el = createTranscriptMessage(event.item_id, "assistant", "Assistant", true);
        }
        const textEl = el.querySelector(".message-text");
        textEl.textContent += event.delta;
        scrollToBottom();
    }

    // Model's text output done
    if (event.type === "response.text.done") {
        let el = document.getElementById(`transcript-${event.item_id}`);
        if (el) {
            el.classList.remove("streaming");
        }
    }
}

function createTranscriptMessage(itemId, role, label, isStreaming) {
    const transcriptList = document.getElementById("transcriptList");
    const messageDiv = document.createElement("div");
    messageDiv.id = `transcript-${itemId}`;
    messageDiv.className = `transcript-message ${role}-message${isStreaming ? " streaming" : ""}`;
    messageDiv.innerHTML = `
        <div class="message-label">${label}</div>
        <div class="message-body">
            <div class="message-text"></div>
            <div class="message-attachments"></div>
        </div>
    `;
    transcriptList.appendChild(messageDiv);
    return messageDiv;
}

function addImageAttachment(messageEl, dataUrl) {
    const attachments = messageEl.querySelector(".message-attachments");
    if (!attachments) return;
    const frame = document.createElement("div");
    frame.className = "message-image";
    const img = document.createElement("img");
    img.src = dataUrl;
    img.alt = "Attached image";
    frame.appendChild(img);
    attachments.appendChild(frame);
}
