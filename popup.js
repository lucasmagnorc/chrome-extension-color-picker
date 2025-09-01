const $ = (sel) => document.querySelector(sel);
const btnStart = $("#btnStart");
const btnStop = $("#btnStop");
const swatch = $("#swatch");
const hexEl = $("#hex");
const rgbEl = $("#rgb");
const copyVal = $("#copyVal");
const btnCopy = $("#btnCopy");

btnStart.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "START_PICKER" }, (res) => {
    if (chrome.runtime.lastError) {
      console.warn(chrome.runtime.lastError.message);
    }
  });
});

btnStop.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "STOP_PICKER" }, (res) => {
    if (chrome.runtime.lastError) {
      console.warn(chrome.runtime.lastError.message);
    }
  });
});

btnCopy.addEventListener("click", async () => {
  const val = copyVal.textContent.trim();
  try {
    await navigator.clipboard.writeText(val);
    btnCopy.textContent = "Copiado!";
  } catch {
    btnCopy.textContent = "Falhou :(";
  }
  setTimeout(() => (btnCopy.textContent = "Copiar"), 1000);
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "PICKER_UPDATE") {
    const { rgb, hex } = msg;
    swatch.style.background = hex;
    hexEl.textContent = hex;
    rgbEl.textContent = rgb;
    copyVal.textContent = hex;
  }
  if (msg?.type === "PICKER_DONE") {
    const { hex } = msg;
    swatch.style.background = hex;
    hexEl.textContent = hex;
    copyVal.textContent = hex;
  }
});
