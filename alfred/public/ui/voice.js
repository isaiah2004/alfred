// Talk to Alfred: a button, then a small sheet with a mic, what you said and what Alfred answered.
// The server turns the line into the same tap the page would make, so every approval still applies.
// Built with textContent only. Hidden under ?capture=1, like the simulated-week badge.
import { el } from './api.js';
import { capture } from './format.js';

const TOKEN = document.querySelector('meta[name="alfred-token"]')?.content ?? '';
const Recognition = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;

async function send(text) {
  try {
    const res = await fetch('/api/voice', { method: 'POST', headers: { 'x-alfred-token': TOKEN, 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
    const body = await res.json().catch(() => ({}));
    return res.ok ? body : { said: String(body.error ?? 'I couldn’t hear that, try again.') };
  } catch { return { said: 'I can’t reach Alfred right now.' }; }
}

function speak(text) {
  try { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(text)); } catch { /* text is still on screen */ }
}

function mount() {
  if (capture || document.getElementById('voice-open')) return;
  const style = (node, css) => { node.style.cssText = css; return node; };
  const heard = style(el('p', { className: 'sub' }, ''), 'margin:8px 0;min-height:1.2em;font-style:italic');
  const said = style(el('p', {}, 'Say what you would tap, like “review my week”.'), 'margin:8px 0;min-height:2.4em');
  said.setAttribute('aria-live', 'polite');
  const ask = async (text) => {
    heard.textContent = `“${text}”`; said.textContent = '…';
    const reply = await send(text);
    said.textContent = String(reply.said ?? ''); speak(said.textContent);
  };
  const controls = [];
  if (Recognition) {
    const mic = el('button', { type: 'button', className: 'chip pick' }, '🎤 Tap to talk');
    mic.id = 'voice-mic';
    mic.onclick = () => {
      const r = new Recognition(); r.lang = 'en-IN'; r.interimResults = true;
      r.onresult = (e) => {
        const last = e.results[e.results.length - 1];
        heard.textContent = last[0].transcript;
        if (last.isFinal) void ask(last[0].transcript);
      };
      r.onerror = () => { mic.textContent = '🎤 Tap to talk'; };
      r.onend = () => { mic.textContent = '🎤 Tap to talk'; };
      mic.textContent = 'Listening…'; r.start();
    };
    controls.push(mic);
  }
  const input = el('input', { type: 'text', placeholder: Recognition ? 'Or type to Alfred' : 'Type to Alfred' });
  input.setAttribute('aria-label', 'Type to Alfred');
  style(input, 'flex:1;min-width:0;padding:8px;border-radius:8px;border:1px solid #8884;font:inherit');
  const form = style(el('form', {}, input, el('button', { type: 'submit', className: 'chip' }, 'Send')), 'display:flex;gap:8px;margin-top:8px');
  form.onsubmit = (e) => { e.preventDefault(); const t = input.value.trim(); if (t) { input.value = ''; void ask(t); } };
  const close = el('button', { type: 'button', className: 'chip' }, 'Close');
  const sheet = style(el('div', { id: 'voice-sheet', hidden: true },
    el('strong', {}, 'Talk to Alfred'), heard, said, style(el('div', {}, ...controls, close), 'display:flex;gap:8px'), form),
  'position:fixed;left:16px;right:16px;bottom:96px;max-width:420px;margin:0 auto;z-index:50;padding:16px;border-radius:16px;background:var(--card,#fff);color:var(--ink,#111);box-shadow:0 8px 32px #0003');
  sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-label', 'Talk to Alfred');
  const button = style(el('button', { type: 'button', id: 'voice-open', className: 'chip pick' }, 'Talk to Alfred'),
    // The desktop sidebar's foot on /d; above the floating tab bar on /m.
    location.pathname === '/d' ? 'position:fixed;left:16px;bottom:24px;z-index:49' : 'position:fixed;right:16px;bottom:104px;z-index:49');
  button.onclick = () => { sheet.hidden = !sheet.hidden; if (!sheet.hidden) (controls[0] ?? input).focus(); };
  close.onclick = () => { sheet.hidden = true; try { speechSynthesis.cancel(); } catch { /* nothing to stop */ } button.focus(); };
  document.body.append(button, sheet);
}

mount();
