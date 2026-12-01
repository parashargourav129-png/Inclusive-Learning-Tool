const path = require("path");
const express = require("express");
const multer = require("multer");
const pdfParse = require("pdf-parse");

const app = express();
const PORT = process.env.PORT || 3000;

// Limit uploads to 15 MB in memory (no files written to disk)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype === "application/pdf" || file.originalname.toLowerCase().endsWith(".pdf")) {
      cb(null, true);
    } else {
      cb(new Error("Only PDF files are allowed."));
    }
  }
});

// Serve frontend static files from project root
app.use(express.static(path.join(__dirname)));
app.use(express.json({ limit: "2mb" }));

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", service: "Inclusive Learning Tool Backend" });
});

// Optional endpoint if you choose server-side PDF text extraction
app.post("/api/extract-pdf", upload.single("pdf"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "Please attach a PDF file under field name 'pdf'." });
    }
    const data = await pdfParse(req.file.buffer);
    return res.json({
      fileName: req.file.originalname,
      numPages: data.numpages,
      text: data.text
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to parse PDF document." });
  }
});

app.post("/api/summarize", async (req, res) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 20000);

  try {
    const { text } = req.body || {};
    if (!text || !text.trim()) {
      return res.status(400).json({ error: "No text provided to summarize." });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(500).json({ error: "GEMINI_API_KEY is not set on the server." });
    }

    const trimmedText = text.slice(0, 15000);
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: `Summarize the following study material clearly in short, easy-to-listen-to sentences for a visually impaired student. Write the summary in the same language as the study material (for example, Hindi if the study material is in Hindi, English if in English, or match the primary language used):\n\n${trimmedText}`
                }
              ]
            }
          ]
        })
      }
    );

    const data = await response.json();
    if (!response.ok) {
      return res.status(response.status).json({ error: data.error?.message || "Summarization failed." });
    }

    const summary =
      data.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join(" ").trim() || "";
    return res.json({ summary });
  } catch (err) {
    if (err.name === "AbortError") {
      return res.status(504).json({ error: "Summarization request timed out." });
    }
    return res.status(500).json({ error: "Error generating summary." });
  } finally {
    clearTimeout(timeoutId);
  }
});

app.use((err, _req, res, _next) => {
  res.status(400).json({ error: err.message || "Invalid request." });
});

app.listen(PORT, () => {
  console.log(`Inclusive Learning Tool running at http://localhost:${PORT}`);
});