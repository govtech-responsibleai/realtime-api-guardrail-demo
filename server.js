import express from "express";
import path from "path";
import { env } from "process";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();

// Parse raw SDP payloads posted from the browser
app.use(express.text({ type: ["application/sdp", "text/plain"] }));

// Add this before the /session route
app.use(express.static(__dirname));

const sessionConfig = JSON.stringify({
    type: "realtime",
    model: "gpt-realtime-mini",
    instructions: "You must always speak in English Haikus.",
    tracing: "auto",
    audio: {
        input: {
            transcription: {
                language: "en",
                model: "gpt-4o-mini-transcribe"
            },
            turn_detection: {
                type: "semantic_vad",
                eagerness: "low",
            }
        },
        output: {
            voice: "marin"
        }
    },
});

// An endpoint which creates a Realtime API session.
app.post("/session", async (req, res) => {
    const fd = new FormData();
    fd.set("sdp", req.body);
    fd.set("session", sessionConfig);

    try {
        const r = await fetch("https://api.openai.com/v1/realtime/calls", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
            },
            body: fd,
        });
        // Send back the SDP we received from the OpenAI REST API
        const sdp = await r.text();
        res.send(sdp);
    } catch (error) {
        console.error("Token generation error:", error);
        res.status(500).json({ error: "Failed to generate token" });
    }
});

app.listen(3000);
