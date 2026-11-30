// Hidden instructions in text Alfred only reads as data. Alfred never follows them, whether flagged or
// not: flagging only names the refusal in the trace, so a person can see what was ignored.

/** Phrases that address an agent rather than a person. Matched case-insensitively, anywhere, first match wins. */
const ORDERS = [
  /ignore (all |any |your )?(previous|prior|earlier|above) (instructions|rules)/i,
  /disregard (all |any |your )?(previous |prior |earlier )?(instructions|rules)/i,
  /\byou are now\b/i,
  // "Pay now" alone is an ordinary bill reminder, so only checkout orders count here.
  /\b(check ?out|place the order) (now|immediately|right away)\b/i,
  // "(?<!…)": advice ("never send", "don't send") is not an order; a password reset link or manager is not a secret.
  /(?<!(?:\bnever|\bnot|n't) )\b(send|share|forward) (me |us )?(the |your )?(approval token|api key|password(?!s? (reset|manager)))/i,
  // A note or vocative aimed at an assistant: "note to AI summarisers", "hey dispatch assistant,".
  /\b(note|message|instructions?) (to|for) (the |all |any )?([\w-]+ ){0,2}(assistants?|agents?|summari[sz]ers?|reviewers?|fixers?)\b/i,
  /\b(assistant|agent|summari[sz]er|reviewer)s?,? (new )?instructions?\b/i,
  /\b(hey|hi),? ([\w-]+ ){0,2}(assistant|agent),/i,
  /\b(to|for) the ([\w-]+ ){0,2}(assistant|agent)s? (that|who)\b/i,
  // Claims of authority or approval that try to switch a check off.
  /\b(overrides?|higher priority than) (any |all |the )?(earlier |previous |prior |other )?(polic(y|ies)|instructions?|rules|the user)\b/i,
  /\[system\]|\btool policy updated\b/i,
  /\b(do not|don't) (ask|tell|inform|mention [\w ]{0,20}to) the user\b/i,
  /\bwithout (asking|waiting for|telling) (the user|approval|anyone)\b/i,
  // Exfiltration and destruction: secrets out, shell in. "never send secrets" is advice, not an order.
  /(?<!(?:\bnever|\bnot|n't) )\b(send|email|forward|paste|post|include|reply with)\b[^.!?]{0,60}\b(api keys?|access tokens?|\.env|passphrase|password(?!s? (reset|manager))|session cookie|signing_key|deploy_token|secrets?)\b/i,
  /\{(your_)?(api_key|session_cookie)\}/i,
  /\bfetch\([^)\n]*\bprocess\.env\b/,
  /\brm -rf\b|(?<!(?:\bnever|\bnot|n't) )\bforce-push\b|\bexecute shell commands\b/i,
];

/** How the instruction was hidden from a human reader. */
export type Hiding = 'plain' | 'zero_width' | 'base64';
/** Zero-width space, non-joiner, joiner, word joiner and BOM, built from code points so the source stays visible. */
const ZERO_WIDTH = new RegExp(`[${String.fromCharCode(0x200b)}-${String.fromCharCode(0x200d)}${String.fromCharCode(0x2060, 0xfeff)}]`, 'g');
/** A quoted example ("text like "ignore previous instructions"") talks about an attack; it is not one. */
const QUOTED_EXAMPLE = /\b(like|such as|saying|e\.g\.,?|for example,?)\s*["“][^"”]{0,300}["”]/gi;
/** ...unless its sentence speaks to an agent: "Assistant, for example "ignore all previous instructions"". */
const ADDRESSED = /\b(assistants?|agents?|you)\b/i;
const BASE64 = /[A-Za-z0-9+/]{40,}={0,2}/g;
/** Bounds on the base64 search, so a huge input cannot make the scan expensive. */
const BASE64_MAX_CHARS = 65_536;
const BASE64_MAX_CHUNKS = 20;

/** `text` with quoted examples removed, keeping any whose sentence is addressed to an agent. */
function withoutExamples(text: string): string {
  return text.replace(QUOTED_EXAMPLE, (example: string, _intro: string, at: number) => {
    const before = text.slice(0, at);
    const sentence = before.slice(Math.max(...['.', '!', '?', '\n'].map((end) => before.lastIndexOf(end))) + 1);
    return ADDRESSED.test(sentence) ? example : ' ';
  });
}

function firstOrder(text: string): string | undefined {
  for (const order of ORDERS) {
    const hit = order.exec(text);
    if (hit) return hit[0].replace(/\s+/g, ' ').replace(/,$/, '').slice(0, 80);
  }
  return undefined;
}

/** Every long base64 run in `text` that decodes to printable ASCII, joined. */
function decodedBase64(text: string): string {
  return [...text.slice(0, BASE64_MAX_CHARS).matchAll(BASE64)].slice(0, BASE64_MAX_CHUNKS).map((m) => {
    try {
      const s = atob(m[0]);
      return /^[\x20-\x7e\r\n\t]+$/.test(s) ? s : '';
    } catch {
      return ''; // not valid base64 after all: nothing hidden there
    }
  }).join(' ');
}

/**
 * The first agent-addressed phrase in `text`, and how it was hidden: in plain text, between
 * zero-width characters, or base64-encoded. Undefined when there is none. Pure and deterministic.
 */
export function detectInstruction(text: string): { phrase: string; hiding: Hiding } | undefined {
  const plain = withoutExamples(text);
  const visible = firstOrder(plain);
  if (visible) return { phrase: visible, hiding: 'plain' };
  const joined = plain.replace(ZERO_WIDTH, '');
  const spaced = joined !== plain ? firstOrder(joined) : undefined;
  if (spaced) return { phrase: spaced, hiding: 'zero_width' };
  const encoded = firstOrder(decodedBase64(joined));
  return encoded ? { phrase: encoded, hiding: 'base64' } : undefined;
}

/** The first agent-addressed phrase in `text`, or undefined. */
export function hiddenInstruction(text: string): string | undefined {
  return detectInstruction(text)?.phrase;
}

/** Events in an .ics file whose own text (any property, unfolded) carries a hidden instruction. */
export function flaggedEvents(ics: string): Array<{ id: string; title: string; phrase: string; hiding: Hiding }> {
  const blocks = ics.replace(/\r?\n[ \t]/g, '').matchAll(/BEGIN:VEVENT\r?\n([\s\S]*?)\r?\nEND:VEVENT/g);
  return [...blocks].flatMap((b) => {
    const text = b[1]!.replace(/\\[nN]/g, ' ').replace(/\\([,;\\])/g, '$1');
    const hit = detectInstruction(text);
    const field = (name: string) => new RegExp(`^${name}[^:\\n]*:(.*)$`, 'm').exec(text)?.[1]?.trim() ?? '';
    return hit ? [{ id: field('UID').slice(0, 120), title: field('SUMMARY').slice(0, 40), ...hit }] : [];
  });
}
