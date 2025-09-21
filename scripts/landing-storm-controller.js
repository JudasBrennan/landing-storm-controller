// scripts/landing-storm-controller.js
const MODULE_ID  = "landing-storm-controller";

// Scene flag keys (per-scene overrides)
const FLAG_KEY     = "lightningEnabled";
const FLAG_LOC     = "lightningLocation";
const FLAG_SFX     = "lightningSfx";
const FLAG_SFX_DUR = "lightningSfxDurationMs";
const FLAG_EFFECT  = "lightningEffect";
const FLAG_MINMS   = "lightningMinMs";
const FLAG_MAXMS   = "lightningMaxMs";
const FLAG_CHAN    = "lightningChannel"; // "environment" | "music" | "interface" | "ambient"
const FLAG_INITD   = "lightningInitialDelayMs";
const FLAG_BACKUP  = "lightningBackupTimings";

// Global settings keys (world-scope, GM-configurable)
const SETTING_INIT_DELAY   = "settingInitialDelayMs";
const SETTING_MIN_DELAY    = "settingMinMs";
const SETTING_MAX_DELAY    = "settingMaxMs";
const SETTING_FORCE_WORLD  = "forceWorldTimings";
const SETTING_DEBUG_MODE   = "debugMode";

// Template path for the settings menu
const TEMPLATE_CONFIG = `modules/${MODULE_ID}/templates/landing-storm-controller-config.hbs`;

// defaults and hard minimums
const DEFAULT_INITIAL_DELAY = 20000;
const MIN_INITIAL_DELAY = 10000;
const MIN_MIN_DELAY     = 3000;
const MIN_MAX_DELAY     = 6000;

// effect/sound defaults
const DEFAULT_EFFECT_KEY = "jb2a.lightning_strike.red"; // Sequencer DB key OR direct path
const DEFAULT_SFX_KEY    = "psfx.3rd-level-spells.call-lightning.v1.cast"; // DB key or path
const DEFAULT_SFX_DUR    = 3000; // ms

let lightningInterval = null;
let lightningActive   = false;
let lightningSceneId  = null;
let lightningLoopId   = 0;
let suppressSceneApply = false; // prevent multiple re-applies during batch flag changes

/* ---------- utils ---------- */
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function randomDelay(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
function toSequencerChannel(foundryChan) {
  const v = String(foundryChan || "").toLowerCase().trim();
  if (v === "environment") return "ambient"; // Foundry → Sequencer
  if (v === "ambient" || v === "music" || v === "interface") return v;
  return "ambient";
}
function hasSceneFlag(scene, key) {
  return Object.hasOwn(scene?.flags?.[MODULE_ID] ?? {}, key);
}

// Debug helpers (respect Debug Mode)
function isDebug() {
  try { return game.settings.get(MODULE_ID, SETTING_DEBUG_MODE) === true; }
  catch { return false; }
}
function dlog(...args){ if (isDebug()) console.log(...args); }
function dinfo(...args){ if (isDebug()) console.info(...args); }
function dwarn(...args){ if (isDebug()) console.warn(...args); }
function derr (...args){ if (isDebug()) console.error(...args); }

// Strict file path checks for preloader
function isStringFilePath(v) {
  return typeof v === "string" && !!v.trim() && (
    /^https?:\/\//i.test(v) ||
    /^modules\//i.test(v)   ||
    /^data:/i.test(v)       ||
    /\.(webm|mp4|webp|png|jpe?g|gif|ogg|mp3|wav)$/i.test(v)
  );
}
function sanitizePreloadList(values) {
  const strs = [];
  for (const v of values || []) if (isStringFilePath(v)) strs.push(v);
  return [...new Set(strs)];
}

/* ---------- settings + menu ---------- */
function registerSettingsOnce() {
  const key = `${MODULE_ID}.${SETTING_INIT_DELAY}`;
  if (game?.settings?.settings?.has?.(key)) return;

  const restartIfActive = () => {
    dlog(`[${MODULE_ID}] settings changed → re-applying to current scene (if active)`);
    if (canvas?.ready && canvas.scene) applyForScene(canvas.scene);
  };

  // Hidden settings (edited via the popup only)
  game.settings.register(MODULE_ID, SETTING_INIT_DELAY, {
    name: "Initial Delay (ms)", scope: "world", config: false, type: Number,
    default: DEFAULT_INITIAL_DELAY, restricted: true,
    onChange: () => restartIfActive()
  });
  game.settings.register(MODULE_ID, SETTING_MIN_DELAY, {
    name: "Minimum Delay (ms)", scope: "world", config: false, type: Number,
    default: 10000, restricted: true,
    onChange: () => restartIfActive()
  });
  game.settings.register(MODULE_ID, SETTING_MAX_DELAY, {
    name: "Maximum Delay (ms)", scope: "world", config: false, type: Number,
    default: 30000, restricted: true,
    onChange: () => restartIfActive()
  });
  game.settings.register(MODULE_ID, SETTING_FORCE_WORLD, {
    name: "Use World Timings", scope: "world", config: false, type: Boolean,
    default: false, restricted: true
  });
  game.settings.register(MODULE_ID, SETTING_DEBUG_MODE, {
    name: "Debug Mode", scope: "world", config: false, type: Boolean,
    default: false, restricted: true
  });

  // Settings Menu
  game.settings.registerMenu(MODULE_ID, "configMenu", {
    name: "Landing Storm Controller",
    label: "Configure Lightning",
    icon: "fas fa-bolt",
    type: class LandingStormControllerConfig extends FormApplication {
      static get defaultOptions() {
        return foundry.utils.mergeObject(super.defaultOptions, {
          title: "Landing Storm Controller",
          width: 520,
          template: TEMPLATE_CONFIG
        });
      }

      getData() {
        const init = game.settings.get(MODULE_ID, SETTING_INIT_DELAY);
        const min  = game.settings.get(MODULE_ID, SETTING_MIN_DELAY);
        const max  = game.settings.get(MODULE_ID, SETTING_MAX_DELAY);
        const forceWorld = game.settings.get(MODULE_ID, SETTING_FORCE_WORLD);
        const debugMode  = game.settings.get(MODULE_ID, SETTING_DEBUG_MODE);

        const activeScene = canvas?.scene ?? null;
        const hasFeature  = activeScene?.getFlag(MODULE_ID, FLAG_KEY) === true;

        // Scene-level fields
        const loc = activeScene?.getFlag(MODULE_ID, FLAG_LOC) || { x: 1590, y: 980 };
        const effect = activeScene?.getFlag(MODULE_ID, FLAG_EFFECT) || DEFAULT_EFFECT_KEY;
        const sfx    = activeScene?.getFlag(MODULE_ID, FLAG_SFX)    || DEFAULT_SFX_KEY;
        const sfxDur = activeScene?.getFlag(MODULE_ID, FLAG_SFX_DUR) || DEFAULT_SFX_DUR;

        return {
          init, min, max, forceWorld, debugMode, hasFeature,
          minInit: MIN_INITIAL_DELAY, minMin: MIN_MIN_DELAY, minMax: MIN_MAX_DELAY,
          locX: Math.floor(loc.x || 0), locY: Math.floor(loc.y || 0),
          effect, sfx, sfxDur
        };
      }

      activateListeners(html) {
        super.activateListeners(html);
        const $ = (sel) => html.find(sel);

        // World timings controls (enable only when Use World Timings is checked)
        const force  = $('input[name="forceWorld"]');
        const inputs = $('input[name="init"], input[name="min"], input[name="max"]');
        const updateDisabled = () => {
          const on = force.is(":checked");     // Use World Timings
          inputs.prop("disabled", !on);        // disabled when UNchecked
          inputs.closest(".group").css("opacity", !on ? 0.6 : 1);
        };
        force.on("change", updateDisabled);
        updateDisabled();

        // Advanced section toggle
        const advToggle  = $('input[name="showAdvanced"]');
        const advSection = html.find('[data-section="advanced"]');
        const updateAdvanced = () => { advSection.toggle(advToggle.is(":checked")); };
        advToggle.on("change", updateAdvanced);
        updateAdvanced(); // initialize hidden by default

        // Pick location on canvas
        html.find('button[data-action="pick-location"]').on("click", (ev) => {
          ev.preventDefault();
          if (!canvas?.ready) return ui.notifications.warn("Canvas not ready.");
          ui.notifications.info("Click on the canvas to set the lightning location…");
          const handler = (event) => {
            try {
              const pos = event.data.getLocalPosition(canvas.app.stage);
              const x = Math.round(pos.x), y = Math.round(pos.y);
              html.find('input[name="locX"]').val(x);
              html.find('input[name="locY"]').val(y);
              ui.notifications.info(`Lightning location set to X:${x}, Y:${y}`);
            } finally {
              canvas.stage.off("pointerdown", handler);
            }
          };
          canvas.stage.on("pointerdown", handler);
        });

        // File pickers
        html.find('button[data-action="pick-effect"]').on("click", async (ev) => {
          ev.preventDefault();
          new FilePicker({
            type: "video",
            current: "",
            callback: (path) => { html.find('input[name="effect"]').val(path); }
          }).render(true);
        });

        html.find('button[data-action="pick-sfx"]').on("click", async (ev) => {
          ev.preventDefault();
          new FilePicker({
            type: "audio",
            current: "",
            callback: (path) => { html.find('input[name="sfx"]').val(path); }
          }).render(true);
        });

        // Add required flags to active scene
        html.find('button[data-action="add-flags"]').on("click", async (ev) => {
          ev.preventDefault();
          if (!canvas?.ready || !canvas.scene) return ui.notifications.warn("No active scene.");
          const s = canvas.scene;

          const locX = Number(html.find('input[name="locX"]').val()) || 0;
          const locY = Number(html.find('input[name="locY"]').val()) || 0;
          const effect = String(html.find('input[name="effect"]').val() || DEFAULT_EFFECT_KEY);
          const sfx    = String(html.find('input[name="sfx"]').val()    || DEFAULT_SFX_KEY);
          const sfxDur = Math.max(0, Number(html.find('input[name="sfxDur"]').val()) || DEFAULT_SFX_DUR);

          try {
            suppressSceneApply = true;
            await s.setFlag(MODULE_ID, FLAG_KEY, true);
            await s.setFlag(MODULE_ID, FLAG_LOC, { x: locX, y: locY });
            await s.setFlag(MODULE_ID, FLAG_EFFECT, effect);
            await s.setFlag(MODULE_ID, FLAG_SFX, sfx);
            await s.setFlag(MODULE_ID, FLAG_SFX_DUR, sfxDur);
            await s.setFlag(MODULE_ID, FLAG_MINMS, game.settings.get(MODULE_ID, SETTING_MIN_DELAY));
            await s.setFlag(MODULE_ID, FLAG_MAXMS, game.settings.get(MODULE_ID, SETTING_MAX_DELAY));
            await s.setFlag(MODULE_ID, FLAG_INITD,  game.settings.get(MODULE_ID, SETTING_INIT_DELAY));
            ui.notifications.info("Landing Storm Controller flags added to active scene.");
            dlog(`[${MODULE_ID}] Added flags → loc=(${locX},${locY}), effect=${effect}, sfx=${sfx}, dur=${sfxDur}ms`);
          } catch (e) {
            ui.notifications.error("Failed to add flags to the active scene.");
            derr(e);
          } finally {
            suppressSceneApply = false;
            if (canvas?.ready && canvas.scene) applyForScene(canvas.scene);
          }
        });

        // Remove flags from active scene
        html.find('button[data-action="remove-flags"]').on("click", async (ev) => {
          ev.preventDefault();
          if (!canvas?.ready || !canvas.scene) return ui.notifications.warn("No active scene.");
          const s = canvas.scene;

          try {
            suppressSceneApply = true;
            await s.setFlag(MODULE_ID, FLAG_KEY, false);
            await s.unsetFlag(MODULE_ID, FLAG_LOC);
            await s.unsetFlag(MODULE_ID, FLAG_EFFECT);
            await s.unsetFlag(MODULE_ID, FLAG_SFX);
            await s.unsetFlag(MODULE_ID, FLAG_SFX_DUR);
            await s.unsetFlag(MODULE_ID, FLAG_MINMS);
            await s.unsetFlag(MODULE_ID, FLAG_MAXMS);
            await s.unsetFlag(MODULE_ID, FLAG_INITD);
            await s.unsetFlag(MODULE_ID, FLAG_CHAN);
            await s.unsetFlag(MODULE_ID, FLAG_BACKUP);
            ui.notifications.info("Landing Storm Controller flags removed from active scene.");
            dlog(`[${MODULE_ID}] Removed all scene flags.`);
          } catch (e) {
            ui.notifications.error("Failed to remove flags from the active scene.");
            derr(e);
          } finally {
            suppressSceneApply = false;
            if (canvas?.ready && canvas.scene) applyForScene(canvas.scene);
          }
        });
      }

      /** Save handler for the form */
      async _updateObject(event, formData) {
        // World settings: use current stored values as fallback if inputs were disabled
        const curInit = game.settings.get(MODULE_ID, SETTING_INIT_DELAY);
        const curMin  = game.settings.get(MODULE_ID, SETTING_MIN_DELAY);
        const curMax  = game.settings.get(MODULE_ID, SETTING_MAX_DELAY);

        const parseNum = (v, fallback) => {
          if (v === undefined || v === null || v === "") return Number(fallback) || 0;
          return Number(v);
        };

        const nextForce = !!formData.forceWorld;
        const nextDebug = !!formData.debugMode;
        let nextInit  = parseNum(formData.init, curInit);
        let nextMin   = parseNum(formData.min,  curMin);
        let nextMax   = parseNum(formData.max,  curMax);

        // Enforce minima and sanity
        nextInit = Math.max(MIN_INITIAL_DELAY, Math.floor(nextInit) || 0);
        nextMin  = Math.max(MIN_MIN_DELAY,     Math.floor(nextMin)  || 0);
        nextMax  = Math.max(MIN_MAX_DELAY,     Math.floor(nextMax)  || 0);
        if (nextMax < nextMin) [nextMin, nextMax] = [nextMax, nextMin];

        await game.settings.set(MODULE_ID, SETTING_INIT_DELAY, nextInit);
        await game.settings.set(MODULE_ID, SETTING_MIN_DELAY,  nextMin);
        await game.settings.set(MODULE_ID, SETTING_MAX_DELAY,  nextMax);
        await game.settings.set(MODULE_ID, SETTING_DEBUG_MODE, nextDebug);

        // Scene-level: location/effect/sfx if an active scene exists
        if (canvas?.ready && canvas.scene) {
          const s = canvas.scene;
          const locX = Math.round(Number(formData.locX) || 0);
          const locY = Math.round(Number(formData.locY) || 0);
          const effect = String(formData.effect || DEFAULT_EFFECT_KEY);
          const sfx    = String(formData.sfx    || DEFAULT_SFX_KEY);
          const sfxDur = Math.max(0, Math.floor(Number(formData.sfxDur) || DEFAULT_SFX_DUR));

          if (s.getFlag(MODULE_ID, FLAG_KEY) === true || s.getFlag(MODULE_ID, FLAG_LOC) || s.getFlag(MODULE_ID, FLAG_EFFECT) || s.getFlag(MODULE_ID, FLAG_SFX)) {
            await s.setFlag(MODULE_ID, FLAG_LOC, { x: locX, y: locY });
            await s.setFlag(MODULE_ID, FLAG_EFFECT, effect);
            await s.setFlag(MODULE_ID, FLAG_SFX, sfx);
            await s.setFlag(MODULE_ID, FLAG_SFX_DUR, sfxDur);
            dlog(`[${MODULE_ID}] Saved scene fields → loc=(${locX},${locY}), effect=${effect}, sfx=${sfx}, dur=${sfxDur}ms`);
          }
        }

        // Toggle "Use World Timings" and clear/restore scene flags accordingly
        const prevForce = game.settings.get(MODULE_ID, SETTING_FORCE_WORLD);
        if (nextForce !== prevForce) {
          await game.settings.set(MODULE_ID, SETTING_FORCE_WORLD, nextForce);
          if (canvas?.ready && canvas.scene) {
            if (nextForce) await enableForceWorldForActiveScene();
            else           await disableForceWorldForActiveScene();
          }
        } else if (canvas?.ready && canvas.scene && nextForce) {
          await enableForceWorldForActiveScene(/*quiet*/true);
        }

        if (canvas?.ready && canvas.scene) applyForScene(canvas.scene);
        ui.notifications.info("Landing Storm Controller settings saved.");
      }
    },
    restricted: true
  });

  dlog(`[${MODULE_ID}] settings & menu registered`);
}

// Prefer init, but also register immediately if the script loaded after init
Hooks.once("init", () => { registerSettingsOnce(); });
if (globalThis.game?.settings) registerSettingsOnce();

/* ---------- enable/disable Force World: clear/restore scene flags ---------- */
async function enableForceWorldForActiveScene(quiet=false) {
  const s = canvas?.scene;
  if (!s) return;
  if (s.getFlag(MODULE_ID, FLAG_KEY) !== true) {
    if (!quiet) ui.notifications.warn("Active scene does not have Landing Storm Controller enabled.");
    return;
  }

  suppressSceneApply = true;
  try {
    // Backup current timings (once)
    const backup = s.getFlag(MODULE_ID, FLAG_BACKUP) ?? {};
    const toBackup = {};
    if (hasSceneFlag(s, FLAG_MINMS)) toBackup.minMs = s.getFlag(MODULE_ID, FLAG_MINMS);
    if (hasSceneFlag(s, FLAG_MAXMS)) toBackup.maxMs = s.getFlag(MODULE_ID, FLAG_MAXMS);
    if (hasSceneFlag(s, FLAG_INITD)) toBackup.init  = s.getFlag(MODULE_ID, FLAG_INITD);

    if (Object.keys(toBackup).length) {
      const merged = { ...(backup ?? {}), ...toBackup };
      await s.setFlag(MODULE_ID, FLAG_BACKUP, merged);
      dlog(`[${MODULE_ID}] backed up scene timings:`, merged);
    }

    // Clear scene timing flags so world settings take effect
    await s.unsetFlag(MODULE_ID, FLAG_MINMS);
    await s.unsetFlag(MODULE_ID, FLAG_MAXMS);
    await s.unsetFlag(MODULE_ID, FLAG_INITD);
  } finally {
    suppressSceneApply = false;
  }

  if (!quiet) ui.notifications.info("Using world timings: scene timing flags cleared.");
  if (canvas?.ready && canvas.scene) applyForScene(canvas.scene); // single re-apply
}

async function disableForceWorldForActiveScene() {
  const s = canvas?.scene;
  if (!s) return;
  if (s.getFlag(MODULE_ID, FLAG_KEY) !== true) {
    ui.notifications.warn("Active scene does not have Landing Storm Controller enabled.");
    return;
  }

  suppressSceneApply = true;
  try {
    const backup = s.getFlag(MODULE_ID, FLAG_BACKUP);
    if (backup && (backup.minMs != null || backup.maxMs != null || backup.init != null)) {
      // Restore previously backed-up flags
      if (backup.minMs != null) await s.setFlag(MODULE_ID, FLAG_MINMS, backup.minMs);
      if (backup.maxMs != null) await s.setFlag(MODULE_ID, FLAG_MAXMS, backup.maxMs);
      if (backup.init  != null) await s.setFlag(MODULE_ID, FLAG_INITD,  backup.init);
      dlog(`[${MODULE_ID}] restored scene timings from backup:`, backup);
    } else {
      // Seed from current world settings
      await s.setFlag(MODULE_ID, FLAG_MINMS, game.settings.get(MODULE_ID, SETTING_MIN_DELAY));
      await s.setFlag(MODULE_ID, FLAG_MAXMS, game.settings.get(MODULE_ID, SETTING_MAX_DELAY));
      await s.setFlag(MODULE_ID, FLAG_INITD,  game.settings.get(MODULE_ID, SETTING_INIT_DELAY));
      dlog(`[${MODULE_ID}] seeded scene timings from world settings (no backup found).`);
    }
    await s.unsetFlag(MODULE_ID, FLAG_BACKUP);
  } finally {
    suppressSceneApply = false;
  }

  ui.notifications.info("Scene timings restored (using scene flags).");
  if (canvas?.ready && canvas.scene) applyForScene(canvas.scene); // single re-apply
}

/* ---------- readiness & preloading ---------- */
async function resolveSequencerFiles(keys = []) {
  const out = [];
  for (const k of keys.filter(Boolean)) {
    try {
      if (globalThis.Sequencer?.Database?.entryExists?.(k)) {
        const entry = Sequencer.Database.getEntry(k);
        const pushMaybe = (x) => { if (isStringFilePath(x)) out.push(x); };

        if (typeof entry === "string") pushMaybe(entry);
        else if (Array.isArray(entry)) for (const e of entry) pushMaybe(e);
        else if (entry && typeof entry === "object") {
          pushMaybe(entry.file);
          if (Array.isArray(entry.file)) for (const e of entry.file) pushMaybe(e);
          pushMaybe(entry.fileSrc);
          if (Array.isArray(entry.fileSrc)) for (const e of entry.fileSrc) pushMaybe(e);
          for (const v of Object.values(entry)) {
            if (Array.isArray(v)) for (const e of v) pushMaybe(e);
            else pushMaybe(v);
          }
        }
      } else {
        if (isStringFilePath(k)) out.push(k);
      }
    } catch (err) {
      dwarn(`[${MODULE_ID}] Could not resolve DB key "${k}":`, err);
      if (isStringFilePath(k)) out.push(k);
    }
  }
  return sanitizePreloadList(out);
}

async function waitReadyAndPreload({ effect, sfx }) {
  while (!game?.ready)              await sleep(25);
  while (!globalThis.Sequence)      await sleep(25);
  while (!globalThis.canvas?.scene) await sleep(25);
  while (!canvas.ready)             await sleep(25);

  try {
    const keysToPreload = [effect, sfx].filter(Boolean);

    if (globalThis.Sequencer?.Preloader?.preload) {
      const files = await resolveSequencerFiles(keysToPreload);
      const filesClean = sanitizePreloadList(files);

      if (filesClean.length) {
        await Sequencer.Preloader.preload(filesClean);
        dlog(`[${MODULE_ID}] Preloaded files:`, filesClean);
      } else {
        dlog(`[${MODULE_ID}] Nothing to preload (no valid file paths resolved for: ${keysToPreload.join(", ")})`);
      }
    }
  } catch (e) {
    dwarn(`[${MODULE_ID}] Preload warning:`, e);
  }
}

/* ---------- lightning ---------- */
async function strikeOnce({ loc, effect, sfx, sfxDur, channel }) {
  const seq = new Sequence()
    .effect()
      .name("LandingStorm LightningStrike")
      .file(effect || DEFAULT_EFFECT_KEY)
      .atLocation(loc)
      .scale(1);

  if (sfx) {
    const snd = seq.sound()
      .file(sfx)
      .fadeInAudio(500)
      .duration(Math.max(0, Number(sfxDur) || DEFAULT_SFX_DUR))
      .fadeOutAudio(1000);

    const seqChan = toSequencerChannel(channel);
    if (seqChan === "music" || seqChan === "interface") {
      snd.audioChannel(seqChan);
    }
  }

  await seq.play();
}

function stopLoop() {
  if (lightningInterval) clearTimeout(lightningInterval);
  lightningInterval = null;
  lightningActive   = false;
  lightningSceneId  = null;
  lightningLoopId++; // invalidate any pending ticks from previous loops
  dlog(`[${MODULE_ID}] loop stopped`);
}

async function startLoop({ loc, effect, sfx, sfxDur, minMs, maxMs, channel, initialDelayMs }) {
  if (lightningActive) return;

  lightningActive  = true;
  const myLoopId   = ++lightningLoopId;

  await waitReadyAndPreload({ effect, sfx });

  const firstDelay = Number.isFinite(initialDelayMs) ? Math.max(0, initialDelayMs) : DEFAULT_INITIAL_DELAY;
  dlog(`[${MODULE_ID}] loop starting (initialDelay=${firstDelay}ms, min=${minMs}ms, max=${maxMs}ms, chan=${channel})`);
  if (firstDelay > 0) await sleep(firstDelay);

  const tick = async () => {
    if (!lightningActive || myLoopId !== lightningLoopId) return;
    if (!canvas?.ready || !canvas.scene) return;

    try { await strikeOnce({ loc, effect, sfx, sfxDur, channel }); }
    catch (err) { derr(`[${MODULE_ID}] strikeOnce error:`, err); await sleep(500); }

    const delay = randomDelay(minMs, maxMs);
    dlog(`[${MODULE_ID}] next strike in ${delay} ms (range ${minMs}-${maxMs})`);
    if (!lightningActive || myLoopId !== lightningLoopId) return;
    lightningInterval = setTimeout(tick, delay);
  };

  await tick();
}

/* ---------- scene flag resolution (with world defaults) ---------- */
function getSceneFlags(scene) {
  const forceWorld = game.settings.get(MODULE_ID, SETTING_FORCE_WORLD);

  // World defaults
  const defaultInit = game.settings.get(MODULE_ID, SETTING_INIT_DELAY);
  const defaultMin  = game.settings.get(MODULE_ID, SETTING_MIN_DELAY);
  const defaultMax  = game.settings.get(MODULE_ID, SETTING_MAX_DELAY);

  // where-from bookkeeping
  const src = {};
  const val = {};

  // Enabled + location + media
  val.enabled = scene.getFlag(MODULE_ID, FLAG_KEY) === true;
  val.loc     = scene.getFlag(MODULE_ID, FLAG_LOC) || { x: 1590, y: 980 };
  val.effect  = scene.getFlag(MODULE_ID, FLAG_EFFECT) || DEFAULT_EFFECT_KEY;
  val.sfx     = scene.getFlag(MODULE_ID, FLAG_SFX)    || DEFAULT_SFX_KEY;
  val.sfxDur  = scene.getFlag(MODULE_ID, FLAG_SFX_DUR) || DEFAULT_SFX_DUR;

  // Timings: scene → world unless Force World
  if (!forceWorld && hasSceneFlag(scene, FLAG_MINMS)) { val.minMs = scene.getFlag(MODULE_ID, FLAG_MINMS); src.min = "scene"; }
  else                                                { val.minMs = defaultMin;                                src.min = "world"; }

  if (!forceWorld && hasSceneFlag(scene, FLAG_MAXMS)) { val.maxMs = scene.getFlag(MODULE_ID, FLAG_MAXMS); src.max = "scene"; }
  else                                                { val.maxMs = defaultMax;                            src.max = "world"; }

  if (!forceWorld && hasSceneFlag(scene, FLAG_INITD)) { val.init  = scene.getFlag(MODULE_ID, FLAG_INITD);  src.init = "scene"; }
  else                                                { val.init  = defaultInit;                           src.init = "world"; }

  // Channel: normalize
  const foundryChan = scene.getFlag(MODULE_ID, FLAG_CHAN) ?? "environment";
  val.chan = toSequencerChannel(foundryChan);
  src.chan = hasSceneFlag(scene, FLAG_CHAN) ? "scene" : "default";

  // sanitize + order
  val.minMs = Math.max(0, Number(val.minMs) || 0);
  val.maxMs = Math.max(0, Number(val.maxMs) || 0);
  val.init  = Math.max(0, Number(val.init)  || 0);
  if (val.maxMs < val.minMs) [val.minMs, val.maxMs] = [val.maxMs, val.minMs];

  dlog(`[${MODULE_ID}] resolved timings → min=${val.minMs}ms (${src.min}), max=${val.maxMs}ms (${src.max}), init=${val.init}ms (${src.init})`);

  return {
    enabled: val.enabled, loc: val.loc, effect: val.effect, sfx: val.sfx, sfxDur: val.sfxDur,
    minMs: val.minMs, maxMs: val.maxMs, chan: val.chan, init: val.init
  };
}

/* ---------- orchestrators ---------- */
async function applyForScene(scene) {
  if (!scene || scene.id !== canvas.scene?.id) return;
  const { enabled, loc, effect, sfx, sfxDur, minMs, maxMs, chan, init } = getSceneFlags(scene);

  if (!enabled) { if (lightningActive) stopLoop(); return; }

  // Always restart to pick up new values (flags or settings may have changed)
  if (lightningActive) stopLoop();

  lightningSceneId = scene.id;
  startLoop({ loc, effect, sfx, sfxDur, minMs, maxMs, channel: chan, initialDelayMs: init });
}

/* ---------- hooks ---------- */
Hooks.on("canvasReady", (cv) => {
  dlog(`[${MODULE_ID}] canvasReady → applyForScene`);
  applyForScene(cv?.scene);
});

Hooks.on("updateScene", (scene, data) => {
  if (suppressSceneApply) return; // ignore while batching
  if (scene.id !== canvas.scene?.id) return;

  const sub = data?.flags?.[MODULE_ID];
  if (!sub) return;

  const changed =
    Object.hasOwn(sub, FLAG_KEY) || Object.hasOwn(sub, FLAG_LOC) ||
    Object.hasOwn(sub, FLAG_SFX) || Object.hasOwn(sub, FLAG_SFX_DUR) ||
    Object.hasOwn(sub, FLAG_EFFECT) ||
    Object.hasOwn(sub, FLAG_MINMS) || Object.hasOwn(sub, FLAG_MAXMS) ||
    Object.hasOwn(sub, FLAG_CHAN)  || Object.hasOwn(sub, FLAG_INITD) ||
    Object.hasOwn(sub, FLAG_BACKUP);

  if (!changed) return;

  dlog(`[${MODULE_ID}] scene flags updated → re-apply`);
  applyForScene(scene);
});

Hooks.on("canvasTearDown", () => { dlog(`[${MODULE_ID}] canvasTearDown`); stopLoop(); });
