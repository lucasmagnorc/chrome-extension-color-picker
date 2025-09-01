// background.js (service worker - MV3)

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "START_PICKER") {
    startPicker()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => {
        console.error(err);
        sendResponse({ ok: false, error: String(err) });
      });
    return true; // async
  }

  if (msg?.type === "STOP_PICKER") {
    stopPicker()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => {
        console.error(err);
        sendResponse({ ok: false, error: String(err) });
      });
    return true;
  }
});

async function startPicker() {
  const tab = await getActiveTab();
  if (!tab?.id) throw new Error("Nenhuma aba ativa.");

  // Captura um screenshot da aba visível (uma vez). Usaremos para amostrar pixels e gerar o zoom.
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
    format: "png",
  });

  // Injeta a função do picker diretamente (sem arquivo separado).
  await chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: false },
    func: injectedPicker,
    args: [dataUrl],
  });
}

async function stopPicker() {
  const tab = await getActiveTab();
  if (!tab?.id) return;
  await chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: false },
    func: () => {
      if (window.__colorPickerCleanup) window.__colorPickerCleanup();
    },
  });
}

/**
 * Esta função roda DENTRO da página (content-script injetado).
 * Cria um overlay com canvas/lupa que acompanha o mouse, amostra pixels
 * do screenshot (alta performance) e mostra RGB/HEX em tempo real.
 */
function injectedPicker(screenshotDataUrl) {
  if (window.__colorPickerCleanup) {
    // já ativo — remove antes de criar outro
    window.__colorPickerCleanup();
  }

  const state = {
    offscreen: document.createElement("canvas"),
    offctx: null,
    img: new Image(),
    scaleX: 1,
    scaleY: 1,
    dpr: window.devicePixelRatio || 1,
    running: true,
    lastSent: 0, // throttle mensagens ao popup
  };

  // Overlay container
  const overlay = document.createElement("div");
  overlay.id = "__color_picker_overlay__";
  Object.assign(overlay.style, {
    position: "fixed",
    inset: "0",
    zIndex: "2147483647",
    pointerEvents: "none",
  });
  document.documentElement.appendChild(overlay);

  // Lupa (canvas)
  const lensSize = 160;
  const zoom = 8; // fator de zoom (subindo aumenta a “aproximação”)
  const lens = document.createElement("canvas");
  lens.width = lensSize;
  lens.height = lensSize;
  Object.assign(lens.style, {
    position: "fixed",
    width: lensSize + "px",
    height: lensSize + "px",
    borderRadius: "50%",
    boxShadow: "0 8px 24px rgba(0,0,0,.35)",
    outline: "2px solid rgba(255,255,255,.85)",
    pointerEvents: "none",
    transform: "translate(-50%, -50%)",
    background: "#00000010",
    backdropFilter: "saturate(1.2) brightness(1.05)",
  });
  overlay.appendChild(lens);
  const lensCtx = lens.getContext("2d");

  // Retículo
  function drawCrosshair(ctx) {
    const c = lensSize / 2;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(c - 12, c);
    ctx.lineTo(c + 12, c);
    ctx.moveTo(c, c - 12);
    ctx.lineTo(c, c + 12);
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(255,255,255,.9)";
    ctx.stroke();
    ctx.restore();
  }

  // Badge de cor
  const badge = document.createElement("div");
  Object.assign(badge.style, {
    position: "fixed",
    left: "0px",
    top: "0px",
    transform: "translate(14px, 14px)",
    padding: "8px 10px",
    borderRadius: "12px",
    fontFamily:
      "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Ubuntu, Cantarell",
    fontSize: "12px",
    color: "#fff",
    background: "rgba(0,0,0,.7)",
    boxShadow: "0 6px 18px rgba(0,0,0,.3)",
    pointerEvents: "none",
    whiteSpace: "nowrap",
  });
  badge.textContent = "RGB(—)  #———";
  overlay.appendChild(badge);

  // Dica/fechar
  const hint = document.createElement("div");
  hint.textContent = "Clique para copiar • Esc para sair";
  Object.assign(hint.style, {
    position: "fixed",
    bottom: "18px",
    left: "50%",
    transform: "translateX(-50%)",
    padding: "8px 12px",
    borderRadius: "999px",
    fontFamily:
      "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Ubuntu, Cantarell",
    fontSize: "12px",
    color: "#fff",
    background: "rgba(0,0,0,.6)",
    boxShadow: "0 6px 18px rgba(0,0,0,.3)",
    pointerEvents: "none",
  });
  overlay.appendChild(hint);

  // Funções utilitárias
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const toHex = (n) => n.toString(16).padStart(2, "0").toUpperCase();

  function rgbToHex(r, g, b) {
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  }

  function updatePositions(clientX, clientY) {
    lens.style.left = clientX + "px";
    lens.style.top = clientY + "px";

    // posiciona o badge evitando passar da tela
    let bx = clientX + 14;
    let by = clientY + 14;
    const rectW = 140;
    const rectH = 34;
    if (bx + rectW > window.innerWidth - 8) bx = clientX - rectW - 14;
    if (by + rectH > window.innerHeight - 8) by = clientY - rectH - 14;
    badge.style.left = bx + "px";
    badge.style.top = by + "px";
  }

  function sampleAndDraw(clientX, clientY) {
    if (!state.offctx) return;

    // Coordenadas no screenshot (em px do bitmap)
    const sx = Math.round(clientX * state.scaleX);
    const sy = Math.round(clientY * state.scaleY);

    // Área para zoom
    const srcHalf = Math.floor(lensSize / (2 * zoom));
    const x0 = clamp(sx - srcHalf, 0, state.offscreen.width - 1);
    const y0 = clamp(sy - srcHalf, 0, state.offscreen.height - 1);
    const sw = Math.min(srcHalf * 2, state.offscreen.width - x0);
    const sh = Math.min(srcHalf * 2, state.offscreen.height - y0);

    lensCtx.imageSmoothingEnabled = false;
    lensCtx.clearRect(0, 0, lensSize, lensSize);
    lensCtx.drawImage(
      state.offscreen,
      x0,
      y0,
      sw,
      sh,
      0,
      0,
      lensSize,
      lensSize
    );
    drawCrosshair(lensCtx);

    // Pixel central
    const px = clamp(sx, 0, state.offscreen.width - 1);
    const py = clamp(sy, 0, state.offscreen.height - 1);
    const { data } = state.offctx.getImageData(px, py, 1, 1);
    const [r, g, b, a] = data;
    const hex = rgbToHex(r, g, b);
    const rgb = `RGB(${r}, ${g}, ${b})`;
    badge.textContent = `${rgb}  ${hex}`;

    // Envia update ao popup (throttle ~10/s)
    const now = performance.now();
    if (now - state.lastSent > 100) {
      state.lastSent = now;
      chrome.runtime?.sendMessage?.({ type: "PICKER_UPDATE", rgb, hex });
    }
  }

  function onMouseMove(e) {
    if (!state.running) return;
    updatePositions(e.clientX, e.clientY);
    sampleAndDraw(e.clientX, e.clientY);
  }

  function onClick(e) {
    if (!state.running) return;
    e.preventDefault();
    e.stopPropagation();
    // Copia a última cor exibida
    const txt = badge.textContent || "";
    const match = txt.match(/#([0-9A-F]{6})/);
    const hex = match ? `#${match[1]}` : null;
    if (hex) {
      navigator.clipboard.writeText(hex).catch(() => {});
      // feedback rápido
      hint.textContent = `Copiado: ${hex} • Esc para sair`;
      chrome.runtime?.sendMessage?.({ type: "PICKER_DONE", hex });
    }
  }

  function onKeyDown(e) {
    if (e.key === "Escape") cleanup();
  }

  function onScrollOrResize() {
    // Como o screenshot é da “visível atual”, ao rolar/redimensionar a tela
    // refrescamos a imagem para manter precisão.
    refreshScreenshot();
  }

  async function refreshScreenshot() {
    // Pede ao background para recapturar e reinicializar
    try {
      // Pequeno debounce
      if (state._refreshTimer) clearTimeout(state._refreshTimer);
      state._refreshTimer = setTimeout(async () => {
        // Sinaliza para o background disparar novamente a injeção (apenas recarregar imagem)
        // Em vez de reinjetar tudo, usamos chrome.runtime para solicitar novo dataURL
        // Aqui, simplificamos pedindo STOP + START:
        chrome.runtime?.sendMessage?.({ type: "START_PICKER" });
        // E encerramos o atual para evitar múltiplas instâncias
        cleanup();
      }, 180);
    } catch (err) {
      console.warn("Falha ao atualizar screenshot:", err);
    }
  }

  function cleanup() {
    state.running = false;
    window.removeEventListener("mousemove", onMouseMove, true);
    window.removeEventListener("mousedown", onClick, true);
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("scroll", onScrollOrResize, true);
    window.removeEventListener("resize", onScrollOrResize, true);
    overlay.remove();
    delete window.__colorPickerCleanup;
  }

  // Expor cleanup global para o background
  window.__colorPickerCleanup = cleanup;

  // Carrega o screenshot no offscreen canvas
  state.img.onload = () => {
    state.offscreen.width = state.img.width;
    state.offscreen.height = state.img.height;
    state.offctx = state.offscreen.getContext("2d", {
      willReadFrequently: true,
    });
    state.offctx.drawImage(state.img, 0, 0);

    // Relaciona px do viewport com px do bitmap
    state.scaleX = state.offscreen.width / window.innerWidth;
    state.scaleY = state.offscreen.height / window.innerHeight;

    // Listeners
    window.addEventListener("mousemove", onMouseMove, true);
    window.addEventListener("mousedown", onClick, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize, true);
  };
  state.img.src = screenshotDataUrl;
}
