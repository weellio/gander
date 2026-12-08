import { writable, readable } from 'svelte/store';

// A shared clock for countdowns (cache going cold). One timer for the whole page.
export const nowTick = readable(Date.now(), (set) => { const t = setInterval(() => set(Date.now()), 15000); return () => clearInterval(t); });

// localStorage-backed writable store
function persisted(key, initial) {
  let init = initial;
  try { const v = localStorage.getItem(key); if (v != null) init = JSON.parse(v); } catch (_) {}
  const s = writable(init);
  s.subscribe((v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch (_) {} });
  return s;
}

export const avatarMode = persisted('aoc-avatar-mode', 'pixel'); // pixel | abstract | image | gif
export const layout = persisted('aoc-layout', 'office');         // office | tree | mosaic | solo | squad | warroom | broadcast
export const images = persisted('aoc-images', []);               // pool of imported image data URLs
export const imageMap = persisted('aoc-image-map', {});           // per-agent image: { agentKey: dataURL }
export const soundOn = persisted('aoc-sound', true);              // chime when an agent needs input
export const autoUsage = persisted('aoc-auto-usage', true);       // auto-reparse ~/.claude transcripts for cost (disk-heavy)
export const fastPoll = persisted('aoc-fast-poll', true);         // poll agent state at 0.5s (vs 2s) — set false to ease CPU
export const animations = persisted('aoc-animations', true);      // office micro-animations (wandering, water cooler, chatter)
export const floorSprites = persisted('aoc-floor-sprites', true); // goose character sprites on the Office floor (assets/ sheet)
export const desktopNotify = persisted('aoc-desktop-notify', false); // browser Notification when an agent needs input
export const costAlerts = persisted('aoc-cost-alerts', true);     // show per-agent cost chips + the red "runaway" burn highlight
export const briefAloud = persisted('aoc-brief-aloud', false);    // read a new briefing aloud (TTS) when it lands
export const ttsVoice = persisted('aoc-tts-voice', '');           // chosen speech-synthesis voice name ('' = browser default)
export const ttsRate = persisted('aoc-tts-rate', 1);              // speech rate (0.5–2)
// 🏙 Tower view (Tower.svelte)
export const towerDirector = persisted('aoc-tower-director', true); // the camera cuts to whoever is busy
export const towerSignals = persisted('aoc-tower-signals', true);   // light strands for calls that leave the machine
export const towerMotion = persisted('aoc-tower-motion', true);     // its own switch: this PC's reduce-motion setting does not decide it
export const towerHide = persisted('aoc-tower-hide', false);        // Project A / Workshop instead of real names
export const towerFold = persisted('aoc-tower-fold', true);         // a tall tower folds its finished floors into V / X / L storeys
export const towerSky = persisted('aoc-tower-sky', 'auto');         // auto (your clock) | dawn | day | dusk | night
export const towerProcs = persisted('aoc-tower-procs', true);       // the server room strip under the skyline
export const towerShow = persisted('aoc-tower-show', 'today');      // today (every tower since midnight) | live
// 🎙 voice control (VoiceControl.svelte): always-listening ear, wake word, confirmations, spoken answers
export const voiceOn = persisted('aoc-voice', false);
export const voiceWake = persisted('aoc-voice-wake', '');          // '' = the built-in list (hey gander, ok gander, yo gander…)
export const voiceConfirm = persisted('aoc-voice-confirm', true);  // read the action back and wait for a yes
export const voiceSpeak = persisted('aoc-voice-speak', true);      // answer aloud
