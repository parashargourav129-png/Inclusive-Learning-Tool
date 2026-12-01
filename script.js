/* global pdfjsLib, Tesseract */
if (window.pdfjsLib) {
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js";
}

const synth = window.speechSynthesis;
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

// DOM Elements
const statusBanner = document.getElementById("statusBanner");
const tabUpload = document.getElementById("tabUpload");
const tabPaste = document.getElementById("tabPaste");
const panelUpload = document.getElementById("panelUpload");
const panelPaste = document.getElementById("panelPaste");
const ocrLangSelect = document.getElementById("ocrLangSelect");
const dropZone = document.getElementById("dropZone");
const fileInput = document.getElementById("fileInput");
const pasteTextarea = document.getElementById("pasteTextarea");
const loadPastedBtn = document.getElementById("loadPastedBtn");

const playBtn = document.getElementById("playBtn");
const pauseBtn = document.getElementById("pauseBtn");
const stopBtn = document.getElementById("stopBtn");
const prevBtn = document.getElementById("prevBtn");
const nextBtn = document.getElementById("nextBtn");
const voiceCmdBtn = document.getElementById("voiceCmdBtn");
const summarizeBtn = document.getElementById("summarizeBtn");
const readSummaryBtn = document.getElementById("readSummaryBtn");
const summaryOutput = document.getElementById("summaryOutput");

const voiceSelect = document.getElementById("voiceSelect");
const rateRange = document.getElementById("rateRange");
const rateValue = document.getElementById("rateValue");
const pitchRange = document.getElementById("pitchRange");
const pitchValue = document.getElementById("pitchValue");
const sleepTimerSelect = document.getElementById("sleepTimerSelect");

const pageJumpInput = document.getElementById("pageJumpInput");
const pageJumpBtn = document.getElementById("pageJumpBtn");
const searchInput = document.getElementById("searchInput");
const searchNextBtn = document.getElementById("searchNextBtn");

const progressText = document.getElementById("progressText");
const pageIndicator = document.getElementById("pageIndicator");
const readingProgress = document.getElementById("readingProgress");
const docTitleLabel = document.getElementById("docTitleLabel");
const sentencesContainer = document.getElementById("sentencesContainer");

const contrastToggle = document.getElementById("contrastToggle");
const fontDecrease = document.getElementById("fontDecrease");
const fontIncrease = document.getElementById("fontIncrease");

// Application State
let sents = []; // Array of { t: string, page: number }
let idx = 0;
let playing = false;
let gen = 0;
let voices = [];
let docKey = "";
let sleepTimeoutId = null;
let fontSizeRem = 1.0;

let recognition = null;
let listeningCommands = false;
let isSummarizing = false;

function setStatus(msg) {
  statusBanner.textContent = msg;
}

function cleanText(raw) {
  return String(raw || "")
    .normalize("NFC")
    .replace(/\u00ad/g, "") // soft hyphens
    .replace(/([\p{L}\p{N}])-\s*\n\s*([\p{L}\p{N}])/gu, "$1$2") // hyphenated line breaks across scripts
    .replace(/\s+/g, " ")
    .trim();
}

function splitSentences(text, pageNum = 1) {
  const cleaned = cleanText(text);
  if (!cleaned) return [];

  // Splits on standard punctuation, Hindi danda (। / ॥), or newlines
  const rawParts = cleaned.match(/[^.!?।॥\r\n]+[.!?।॥]*\s*/g) || [cleaned];
  const chunks = [];

  for (const part of rawParts) {
    let s = part.trim();
    if (!s) continue;

    while (s.length > 220) {
      let cut = s.lastIndexOf(" ", 220);
      if (cut < 60) cut = 220;
      chunks.push({ t: s.slice(0, cut).trim(), page: pageNum });
      s = s.slice(cut).trim();
    }
    if (s) {
      chunks.push({ t: s, page: pageNum });
    }
  }
  return chunks;
}

function saveProgress() {
  if (!docKey || sents.length === 0) return;
  try {
    localStorage.setItem(`ilt_pos_${docKey}`, String(idx));
  } catch (_) {}
}

function loadSavedProgress(key) {
  try {
    const saved = localStorage.getItem(`ilt_pos_${key}`);
    const parsed = saved ? parseInt(saved, 10) : 0;
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  } catch (_) {
    return 0;
  }
}

function renderSentences() {
  sentencesContainer.innerHTML = "";
  if (sents.length === 0) {
    sentencesContainer.innerHTML = '<p class="placeholder">No readable text found in document.</p>';
    updateProgressUI();
    return;
  }

  const fragment = document.createDocumentFragment();
  sents.forEach((item, i) => {
    const span = document.createElement("span");
    span.className = "sentence";
    span.dataset.index = String(i);
    span.title = `Page ${item.page} — Click to read from here`;
    span.textContent = `${item.t} `;
    span.addEventListener("click", () => {
      idx = i;
      playing = true;
      speak();
    });
    fragment.appendChild(span);
  });

  sentencesContainer.appendChild(fragment);
  highlight();
}

function highlight() {
  const nodes = sentencesContainer.querySelectorAll(".sentence");
  nodes.forEach((node, i) => {
    const isCurrent = i === idx && sents.length > 0;
    node.classList.toggle("active", isCurrent);
    if (isCurrent) {
      node.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  });
  updateProgressUI();
  saveProgress();
}

function updateProgressUI() {
  const total = sents.length;
  if (total === 0) {
    progressText.textContent = "Sentence 0 of 0";
    pageIndicator.textContent = "Page: -";
    readingProgress.value = 0;
    return;
  }

  const safeIdx = Math.min(Math.max(idx, 0), total - 1);
  progressText.textContent = `Sentence ${safeIdx + 1} of ${total}`;
  pageIndicator.textContent = `Page: ${sents[safeIdx].page}`;
  readingProgress.value = Math.round(((safeIdx + 1) / total) * 100);
}

function populateVoices() {
  if (!synth) return;
  voices = synth.getVoices();
  voiceSelect.innerHTML = "";

  if (!voices.length) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "Default System Voice";
    voiceSelect.appendChild(opt);
    return;
  }

  voices.forEach((v, index) => {
    const opt = document.createElement("option");
    opt.value = String(index);
    opt.textContent = `${v.name} (${v.lang})${v.default ? " — Default" : ""}`;
    voiceSelect.appendChild(opt);
  });
}

function detectScriptLang(text) {
  if (/[\u0900-\u097F]/.test(text)) return "hi-IN"; // Devanagari (Hindi)
  if (/[\u0600-\u06FF]/.test(text)) return "ar-SA";
  if (/[\u0980-\u09FF]/.test(text)) return "bn-IN";
  if (/[\u0A80-\u0AFF]/.test(text)) return "gu-IN";
  if (/[\u0B80-\u0BFF]/.test(text)) return "ta-IN";
  if (/[\u0C00-\u0C7F]/.test(text)) return "te-IN";
  return "";
}

function pickBestVoiceForText(text) {
  const selectedVoice = voices[+voiceSelect.value];
  const detectedLang = detectScriptLang(text);

  if (detectedLang && (!selectedVoice || !selectedVoice.lang.toLowerCase().startsWith(detectedLang.slice(0, 2)))) {
    const matchingVoice = voices.find((v) =>
      v.lang.toLowerCase().startsWith(detectedLang.slice(0, 2))
    );
    if (matchingVoice) {
      return { voice: matchingVoice, lang: matchingVoice.lang };
    }
    return { voice: selectedVoice || null, lang: detectedLang };
  }

  return {
    voice: selectedVoice || null,
    lang: selectedVoice?.lang || ""
  };
}

function speak() {
  if (!synth || sents.length === 0) return;

  if (idx < 0) idx = 0;
  if (idx >= sents.length) {
    playing = false;
    idx = 0;
    highlight();
    setStatus("Finished reading the document.");
    return;
  }

  const my = ++gen;
  synth.cancel();
  highlight();

  const currentSentence = sents[idx].t;
  const utter = new SpeechSynthesisUtterance(currentSentence);
  const voiceChoice = pickBestVoiceForText(currentSentence);
  if (voiceChoice.voice) utter.voice = voiceChoice.voice;
  if (voiceChoice.lang) utter.lang = voiceChoice.lang;
  utter.rate = parseFloat(rateRange.value);
  utter.pitch = parseFloat(pitchRange.value);

  utter.onend = () => {
    if (my === gen && playing) {
      idx += 1;
      speak();
    }
  };

  utter.onerror = (event) => {
    if (event.error !== "canceled" && event.error !== "interrupted") {
      setStatus(`Speech error: ${event.error}`);
    }
  };

  synth.speak(utter);
  setStatus(`Reading sentence ${idx + 1} of ${sents.length} (Page ${sents[idx].page}).`);
}

function speakArbitraryText(text, label = "Summary") {
  if (!synth || !text || !text.trim()) return;
  gen += 1;
  playing = false;
  synth.cancel();

  const utter = new SpeechSynthesisUtterance(text.trim());
  const voiceChoice = pickBestVoiceForText(text);
  if (voiceChoice.voice) utter.voice = voiceChoice.voice;
  if (voiceChoice.lang) utter.lang = voiceChoice.lang;
  utter.rate = parseFloat(rateRange.value);
  utter.pitch = parseFloat(pitchRange.value);

  synth.speak(utter);
  setStatus(`Reading ${label} aloud.`);
}

function pauseSpeech() {
  if (!synth) return;
  playing = false;
  synth.cancel();
  setStatus(`Paused at sentence ${idx + 1} of ${sents.length}.`);
}

function stopSpeech() {
  if (!synth) return;
  gen += 1;
  playing = false;
  synth.cancel();
  idx = 0;
  highlight();
  setStatus("Stopped and reset to the beginning.");
}

function setDocumentSentences(items, title, key) {
  gen += 1;
  playing = false;
  if (synth) synth.cancel();

  sents = items;
  docTitleLabel.textContent = title;
  docKey = key;
  summaryOutput.classList.add("placeholder");
  summaryOutput.textContent = 'Click "Summarize Document" to generate a study summary.';

  if (sents.length === 0) {
    idx = 0;
    renderSentences();
    setStatus(
      "No selectable text could be extracted. If this is a scanned PDF, try uploading an image with OCR."
    );
    return;
  }

  const savedIdx = loadSavedProgress(key);
  idx = savedIdx < sents.length ? savedIdx : 0;
  renderSentences();
  setStatus(
    `Loaded "${title}" (${sents.length} sentences). ${
      idx > 0 ? `Resumed at sentence ${idx + 1}.` : "Press Play or Space to start listening."
    }`
  );
}

async function handlePdfFile(file) {
  if (!window.pdfjsLib) {
    setStatus("PDF.js library failed to load. Please check your internet connection.");
    return;
  }

  setStatus(`Extracting text from "${file.name}"...`);
  try {
    const buffer = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({
      data: buffer,
      cMapUrl: "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/standard_fonts/"
    }).promise;

    const allSentences = [];

    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();
      const pageText = textContent.items
        .map((item) => item.str + (item.hasEOL ? "\n" : " "))
        .join("");
      const pageSentences = splitSentences(pageText, pageNum);
      allSentences.push(...pageSentences);
    }

    const key = `${file.name}_${file.size}`;
    setDocumentSentences(allSentences, file.name, key);
  } catch (err) {
    setStatus(`Could not read PDF file "${file.name}". It may be corrupted or password-protected.`);
  }
}

async function handleTextFile(file) {
  try {
    const text = await file.text();
    const items = splitSentences(text, 1);
    const key = `${file.name}_${file.size}`;
    setDocumentSentences(items, file.name, key);
  } catch (_) {
    setStatus(`Could not read text file "${file.name}".`);
  }
}

async function handleImageFile(file) {
  if (!window.Tesseract) {
    setStatus("OCR library failed to load. Please check your internet connection.");
    return;
  }

  const lang = ocrLangSelect ? ocrLangSelect.value : "eng";
  let worker = null;

  try {
    setStatus(`Running OCR (${lang}) on "${file.name}"...`);
    worker = await Tesseract.createWorker(lang);
    const result = await worker.recognize(file);
    const extracted = (result?.data?.text || "").trim();
    const items = splitSentences(extracted, 1);
    const key = `ocr_${lang}_${file.name}_${file.size}`;
    setDocumentSentences(items, `${file.name} (OCR: ${lang})`, key);
  } catch (err) {
    setStatus(`OCR failed for "${file.name}". Try a clearer image or different language.`);
  } finally {
    if (worker) {
      await worker.terminate();
    }
  }
}

function handleUploadedFile(file) {
  if (!file) return;
  const lower = file.name.toLowerCase();

  if (lower.endsWith(".pdf") || file.type === "application/pdf") {
    handlePdfFile(file);
  } else if (lower.endsWith(".txt") || file.type === "text/plain") {
    handleTextFile(file);
  } else if (
    file.type.startsWith("image/") ||
    /\.(png|jpe?g|webp|bmp|gif)$/i.test(lower)
  ) {
    handleImageFile(file);
  } else {
    setStatus("Unsupported file format. Please upload a PDF (.pdf), image, or text (.txt) file.");
  }
}

// Summarization
async function summarizeCurrentDocument() {
  if (isSummarizing) return;
  if (!sents.length) {
    setStatus("Load a PDF, image, or text first before summarizing.");
    return;
  }

  const fullText = sents.map((item) => item.t).join(" ").trim();
  if (!fullText) {
    setStatus("No extracted text available to summarize.");
    return;
  }

  isSummarizing = true;
  summarizeBtn.disabled = true;
  summarizeBtn.textContent = "Summarizing...";
  summaryOutput.classList.remove("placeholder");
  summaryOutput.textContent = "Generating summary...";
  setStatus("Generating study summary...");

  try {
    const res = await fetch("/api/summarize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: fullText })
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || `Server error (${res.status})`);
    }

    const summaryText = (data.summary || "").trim();
    if (!summaryText) {
      throw new Error("Empty summary returned.");
    }

    summaryOutput.textContent = summaryText;
    setStatus("Summary ready. Click 'Read Summary Aloud' or press Play.");
    speakArbitraryText(summaryText, "Summary");
  } catch (err) {
    summaryOutput.textContent = `Could not summarize document: ${err.message}`;
    setStatus(`Summarization failed: ${err.message}`);
  } finally {
    isSummarizing = false;
    summarizeBtn.disabled = false;
    summarizeBtn.textContent = "Summarize Document";
  }
}

// Tabs
tabUpload.addEventListener("click", () => {
  tabUpload.classList.add("active");
  tabUpload.setAttribute("aria-selected", "true");
  tabPaste.classList.remove("active");
  tabPaste.setAttribute("aria-selected", "false");
  panelUpload.hidden = false;
  panelPaste.hidden = true;
});

tabPaste.addEventListener("click", () => {
  tabPaste.classList.add("active");
  tabPaste.setAttribute("aria-selected", "true");
  tabUpload.classList.remove("active");
  tabUpload.setAttribute("aria-selected", "false");
  panelPaste.hidden = false;
  panelUpload.hidden = true;
});

// Upload & Drag-and-Drop
fileInput.addEventListener("change", (e) => {
  handleUploadedFile(e.target.files[0]);
  fileInput.value = "";
});

dropZone.addEventListener("click", (e) => {
  if (e.target !== fileInput && !e.target.closest(".file-label")) {
    fileInput.click();
  }
});

dropZone.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    fileInput.click();
  }
});

["dragenter", "dragover"].forEach((evt) => {
  dropZone.addEventListener(evt, (e) => {
    e.preventDefault();
    dropZone.classList.add("dragover");
  });
});

["dragleave", "drop"].forEach((evt) => {
  dropZone.addEventListener(evt, (e) => {
    e.preventDefault();
    dropZone.classList.remove("dragover");
  });
});

dropZone.addEventListener("drop", (e) => {
  const file = e.dataTransfer?.files?.[0];
  handleUploadedFile(file);
});

loadPastedBtn.addEventListener("click", () => {
  const text = pasteTextarea.value;
  if (!text.trim()) {
    setStatus("Please paste or type some text first.");
    return;
  }
  const items = splitSentences(text, 1);
  setDocumentSentences(items, "Pasted Text", `pasted_${items.length}`);
});

// Playback & Summary Controls
playBtn.addEventListener("click", () => {
  if (!sents.length) {
    setStatus("Load a PDF, image, or text first before pressing Play.");
    return;
  }
  playing = true;
  speak();
});

pauseBtn.addEventListener("click", pauseSpeech);
stopBtn.addEventListener("click", stopSpeech);

prevBtn.addEventListener("click", () => {
  if (!sents.length) return;
  idx = Math.max(0, idx - 1);
  if (playing) {
    speak();
  } else {
    highlight();
    setStatus(`Moved to sentence ${idx + 1} of ${sents.length}.`);
  }
});

nextBtn.addEventListener("click", () => {
  if (!sents.length) return;
  idx = Math.min(sents.length - 1, idx + 1);
  if (playing) {
    speak();
  } else {
    highlight();
    setStatus(`Moved to sentence ${idx + 1} of ${sents.length}.`);
  }
});

summarizeBtn.addEventListener("click", summarizeCurrentDocument);

readSummaryBtn.addEventListener("click", () => {
  if (summaryOutput.classList.contains("placeholder") || !summaryOutput.textContent.trim()) {
    setStatus("Generate a summary first before reading it aloud.");
    return;
  }
  speakArbitraryText(summaryOutput.textContent, "Summary");
});

// Voice, Speed, Pitch, Sleep Timer
rateRange.addEventListener("input", () => {
  rateValue.textContent = `${parseFloat(rateRange.value).toFixed(1)}x`;
  if (playing) speak();
});

pitchRange.addEventListener("input", () => {
  pitchValue.textContent = parseFloat(pitchRange.value).toFixed(1);
  if (playing) speak();
});

sleepTimerSelect.addEventListener("change", () => {
  if (sleepTimeoutId) {
    clearTimeout(sleepTimeoutId);
    sleepTimeoutId = null;
  }
  const mins = parseInt(sleepTimerSelect.value, 10);
  if (mins > 0) {
    sleepTimeoutId = setTimeout(() => {
      pauseSpeech();
      sleepTimerSelect.value = "0";
      setStatus(`Sleep timer ended after ${mins} minutes. Playback paused.`);
    }, mins * 60 * 1000);
    setStatus(`Sleep timer set for ${mins} minutes.`);
  } else {
    setStatus("Sleep timer turned off.");
  }
});

// Page Jump & Search
pageJumpBtn.addEventListener("click", () => {
  if (!sents.length) return;
  const targetPage = parseInt(pageJumpInput.value, 10);
  if (!Number.isFinite(targetPage) || targetPage < 1) {
    setStatus("Enter a valid page number.");
    return;
  }
  const foundIdx = sents.findIndex((s) => s.page >= targetPage);
  if (foundIdx === -1) {
    setStatus(`Page ${targetPage} is beyond the end of this document.`);
    return;
  }
  idx = foundIdx;
  if (playing) {
    speak();
  } else {
    highlight();
    setStatus(`Jumped to page ${sents[idx].page}, sentence ${idx + 1}.`);
  }
});

searchNextBtn.addEventListener("click", () => {
  if (!sents.length) return;
  const query = searchInput.value.trim().toLowerCase();
  if (!query) {
    setStatus("Type a word to search for.");
    return;
  }

  const total = sents.length;
  for (let offset = 1; offset <= total; offset++) {
    const candidate = (idx + offset) % total;
    if (sents[candidate].t.toLowerCase().includes(query)) {
      idx = candidate;
      if (playing) {
        speak();
      } else {
        highlight();
        setStatus(`Found "${query}" at sentence ${idx + 1} (Page ${sents[idx].page}).`);
      }
      return;
    }
  }
  setStatus(`Word "${query}" was not found in this document.`);
});

// Voice Commands
function parseCommand(raw) {
  const s = String(raw || "").toLowerCase();
  if (/summarize|summary|सारांश/.test(s)) return "summarize";
  if (/next page|अगला पेज/.test(s)) return "nextpage";
  if (/previous page|prev page|पिछला पेज/.test(s)) return "prevpage";
  if (/\b(pause|wait|hold on)\b|रुको|रोको/.test(s)) return "pause";
  if (/\b(play|read|start|resume|continue)\b|पढ़ो|शुरू/.test(s)) return "play";
  if (/\b(stop)\b|बंद/.testest(s)) return "stop";
  if (/\b(next|forward|skip)\b|अगला/.test(s)) return "next";
  if (/\b(back|previous|rewind)\b|पीछे|पिछला/.test(s)) return "back";
  if (/\b(repeat|again)\b|दोहराओ/.test(s)) return "repeat";
  if (/\b(faster|speed up)\b|तेज/.test(s)) return "faster";
  if (/\b(slower|slow down)\b|धीमा/.test(s)) return "slower";
  return null;
}

function executeVoiceCommand(cmd) {
  if (!cmd) return;
  switch (cmd) {
    case "summarize":
      summarizeCurrentDocument();
      break;
    case "play":
      playing = true;
      speak();
      break;
    case "pause":
      pauseSpeech();
      break;
    case "stop":
      stopSpeech();
      break;
    case "next":
      nextBtn.click();
      break;
    case "back":
      prevBtn.click();
      break;
    case "repeat":
      if (sents.length) {
        playing = true;
        speak();
      }
      break;
    case "nextpage": {
      if (!sents.length) break;
      const curPage = sents[idx].page;
      const nextP = sents.findIndex((s) => s.page > curPage);
      if (nextP !== -1) {
        idx = nextP;
        if (playing) speak();
        else highlight();
      }
      break;
    }
    case "prevpage": {
      if (!sents.length) break;
      const curPage = Math.max(1, sents[idx].page - 1);
      const prevP = sents.findIndex((s) => s.page >= curPage);
      if (prevP !== -1) {
        idx = prevP;
        if (playing) speak();
        else highlight();
      }
      break;
    }
    case "faster":
      rateRange.value = String(Math.min(2.0, parseFloat(rateRange.value) + 0.2));
      rateRange.dispatchEvent(new Event("input"));
      break;
    case "slower":
      rateRange.value = String(Math.max(0.5, parseFloat(rateRange.value) - 0.2));
      rateRange.dispatchEvent(new Event("input"));
      break;
  }
}

voiceCmdBtn.addEventListener("click", () => {
  if (!SpeechRecognition) {
    setStatus("Voice commands are not supported in this browser. Try Chrome or Edge.");
    return;
  }

  if (!listeningCommands) {
    recognition = new SpeechRecognition();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang = "en-IN";

    recognition.onresult = (event) => {
      const transcript = event.results[event.results.length - 1][0].transcript;
      const cmd = parseCommand(transcript);
      if (cmd) {
        executeVoiceCommand(cmd);
      }
    };

    recognition.onerror = () => {
      setStatus("Microphone error or permission denied for voice commands.");
    };

    recognition.onend = () => {
      if (listeningCommands) {
        try {
          recognition.start();
        } catch (_) {}
      }
    };

    recognition.start();
    listeningCommands = true;
    voiceCmdBtn.setAttribute("aria-pressed", "true");
    voiceCmdBtn.textContent = "Voice Commands: On";
    setStatus(
      "Voice commands active. Say play, pause, stop, next, back, repeat, summarize, next page, faster, or slower."
    );
  } else {
    listeningCommands = false;
    if (recognition) recognition.stop();
    voiceCmdBtn.setAttribute("aria-pressed", "false");
    voiceCmdBtn.textContent = "Voice Commands: Off";
    setStatus("Voice commands turned off.");
  }
});

// Display Accessibility Controls
contrastToggle.addEventListener("click", () => {
  const enabled = document.body.classList.toggle("high-contrast");
  contrastToggle.setAttribute("aria-pressed", String(enabled));
  contrastToggle.textContent = `High Contrast: ${enabled ? "On" : "Off"}`;
  setStatus(`High contrast mode ${enabled ? "enabled" : "disabled"}.`);
});

fontIncrease.addEventListener("click", () => {
  fontSizeRem = Math.min(1.6, +(fontSizeRem + 0.1).toFixed(1));
  document.documentElement.style.setProperty("--font-scale", `${fontSizeRem}rem`);
  setStatus(`Text size increased to ${Math.round(fontSizeRem * 100)}%.`);
});

fontDecrease.addEventListener("click", () => {
  fontSizeRem = Math.max(0.9, +(fontSizeRem - 0.1).toFixed(1));
  document.documentElement.style.setProperty("--font-scale", `${fontSizeRem}rem`);
  setStatus(`Text size decreased to ${Math.round(fontSizeRem * 100)}%.`);
});

// Global Keyboard Shortcuts
document.addEventListener("keydown", (e) => {
  const tag = e.target?.tagName?.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return;

  if (e.code === "Space") {
    e.preventDefault();
    if (!sents.length) return;
    if (playing) pauseSpeech();
    else {
      playing = true;
      speak();
    }
  } else if (e.key === "s" || e.key === "S") {
    e.preventDefault();
    stopSpeech();
  } else if (e.key === "ArrowRight") {
    e.preventDefault();
    nextBtn.click();
  } else if (e.key === "ArrowLeft") {
    e.preventDefault();
    prevBtn.click();
  } else if (e.key === "]") {
    e.preventDefault();
    rateRange.value = String(Math.min(2.0, parseFloat(rateRange.value) + 0.1));
    rateRange.dispatchEvent(new Event("input"));
  } else if (e.key === "[") {
    e.preventDefault();
    rateRange.value = String(Math.max(0.5, parseFloat(rateRange.value) - 0.1));
    rateRange.dispatchEvent(new Event("input"));
  }
});

if (synth && typeof synth.onvoiceschanged !== "undefined") {
  synth.onvoiceschanged = populateVoices;
}
populateVoices();