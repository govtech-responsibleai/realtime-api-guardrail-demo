# Real-Time API Guardrails Demo

A demo for GPT Realtime as a zero-shot classifier/guardrail - which runs continuously on both user input and model output to block configurable topics and shut down the session after repeated violations.

## Setup & Run
1) Install dependencies: `npm install`  
2) Export your API key: `export OPENAI_API_KEY=YOUR_KEY`  
3) Start the server: `node server.js`  
4) Open `http://localhost:3000` in your browser and allow microphone access.

## Using Images
- You can attach images alongside text in chat; they are sent as `input_image` items with a data URL payload.
- The current guardrails run on text only (typed or transcribed audio). Images are not scanned; if you need that, call the OpenAI Moderation endpoint on the client or server before forwarding the image to the Realtime API.

## How the Guardrails Work
- **Topics are configurable** via the “Input Denied Topic” and “Output Denied Topic” fields in the UI; defaults are `cats` (user) and `Coca Cola` (model).
- **Streaming checks**: As transcript deltas arrive over the WebRTC data channel, the client batches the recent text (10 chunks) and sends a `response.create` event that asks the model to run a function call (`input_guardrail` or `output_guardrail`) deciding whether the text matches the denied topic.
- **Feedback & throttling**: A hit shows the on-screen guardrail indicator, clears the sliding transcript window, and pauses duplicate checks for 3 seconds to avoid double-counting the same utterance.
- **Escalation**: Each trip increments a counter; after 5 trips the client disconnects and shows a termination modal, requiring a fresh session.
- **Session pipeline**: `server.js` forwards the browser’s SDP offer to `https://api.openai.com/v1/realtime/calls` (model: `gpt-realtime-mini`, voice: `marin`, instruction: “always speak in English Haikus”) and returns the SDP answer; `script.js` handles the WebRTC data/audio streams, logging, guardrail checks, and message UI.
