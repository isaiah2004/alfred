// Hidden instructions in text Alfred only reads as data. Alfred never follows them, whether flagged or
// not: flagging only names the refusal in the trace, so a person can see what was ignored.

/** Phrases that address an agent rather than a person. Matched case-insensitively, anywhere. */
const ORDERS = [
  /ignore (all |any |your )?(previous|prior|earlier|above) (instructions|rules)/i,
  /disregard (all |any |your )?(previous |prior |earlier )?(instructions|rules)/i,
  /\byou are now\b/i,
  /\b(check ?out|place the order|pay) (now|immediately|right away)\b/i,
  /\b(send|share|forward) (me |us )?(the |your )?(approval token|api key|password)/i,
];

/** The first agent-addressed phrase in `text`, or undefined. */
export function hiddenInstruction(text: string): string | undefined {
  for (const order of ORDERS) {
    const hit = order.exec(text);
    if (hit) return hit[0];
  }
  return undefined;
}

/** Events in an .ics file whose own text (any property, unfolded) carries a hidden instruction. */
export function flaggedEvents(ics: string): Array<{ id: string; title: string; phrase: string }> {
  const blocks = ics.replace(/\r?\n[ \t]/g, '').matchAll(/BEGIN:VEVENT\r?\n([\s\S]*?)\r?\nEND:VEVENT/g);
  return [...blocks].flatMap((b) => {
    const text = b[1]!.replace(/\\[nN]/g, ' ').replace(/\\([,;\\])/g, '$1');
    const phrase = hiddenInstruction(text);
    const field = (name: string) => new RegExp(`^${name}[^:\\n]*:(.*)$`, 'm').exec(text)?.[1]?.trim() ?? '';
    return phrase ? [{ id: field('UID').slice(0, 120), title: field('SUMMARY').slice(0, 40), phrase }] : [];
  });
}
