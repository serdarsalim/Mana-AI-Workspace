// An answer is not an invitation to start another task.
// Stream the first sentence normally; hold later sentences until their intent
// is visible, so a rejected closer never flashes in the bubble or enters memory.

const NO_MEMORY = /\b(?:I (?:don['’]t|do not|can['’]t|cannot) (?:remember|recall|find)|I (?:don['’]t|do not) have[^.!?]{0,100}\b(?:record|memory|anything|plan)|no (?:record|memory)|nothing[^.!?]{0,60}\b(?:remember|memory|record)|not[^.!?]{0,35}\b(?:memory|record))\b/i;
const INVITATION = /^(?:(?:do you )?want me to|would you like me to|let me know (?:if|when)|happy to help|anything else(?: I can| you need|\s*\?)|if you(?:['’]d| would) like,? I\b)/i;
const MEMORY_INVITATION = /^if you (?:tell|show|send|share|give|describe|explain|remind|paste|bring)\b[^.!?]{0,240}\bI(?:['’]ll| will| can| could)\b/i;
const MORE_OPTIONS = /^(?:if you want (?:something|another|a different|more|an alternative)\b|another option (?:is|would be)\b|I can also\b)/i;
const ASKED_OPTIONS = /\b(options?|alternatives?|choices?|ideas|compare|versus|vs|or)\b|\b(?:a few|several|two|three|four|[2-9]) (?:films?|movies?|books?|ideas|recommendations?|ways|suggestions?)\b|\bwhat (?:else )?(?:can|could) you (?:do|help)\b/i;

/** Deliberately narrow: preserve partial recollection, actual advice and
 * questions needed to identify a row. Quoted examples aren't invitations. */
export function isClosingOffer(sentence: string, answer: string, message: string): boolean {
  const text = sentence.trim();
  // Literal wording and explicitly requested follow-up questions are content.
  if (/^(?:(?:please|(?:can|could|would) you(?: please)?)\s+)?(?:say|repeat|quote|translate)\b|\bask me\b/i.test(message)) return false;
  return INVITATION.test(text)
    || NO_MEMORY.test(answer) && MEMORY_INVITATION.test(text)
    || !ASKED_OPTIONS.test(message) && MORE_OPTIONS.test(text);
}

function boundary(text: string): number | null {
  for (const match of text.matchAll(/[.!?]["'’”*)\]]*\s+(?=[\p{L}\p{N}"'“‘*(])/gu)) {
    const index = match.index!;
    // The dot in an abbreviation is not the end of the sentence.
    if (text[index] === '.' && /\b(?:e\.g|i\.e|etc|vs|approx|incl|Mr|Mrs|Ms|Dr|Prof|St)\.$/i.test(text.slice(0, index + 1))) continue;
    return index + match[0].trimEnd().length;
  }
  return null;
}

export class ReplyStream {
  private pending = '';
  private emitted = 0;
  private first = true;
  private answer = '';
  suppressed = 0;
  constructor(private message = '') {}

  push(chunk: string): string {
    this.pending += chunk;
    let out = '';
    for (let end; (end = boundary(this.pending)) !== null;) {
      const sentence = this.pending.slice(0, end);
      if (this.first || !isClosingOffer(sentence, this.answer, this.message)) {
        out += sentence.slice(this.emitted);
        this.answer += sentence;
      } else this.suppressed++;
      this.first = false;
      this.pending = this.pending.slice(end);
      this.emitted = Math.max(0, this.emitted - end);
    }
    if (this.first) {
      out += this.pending.slice(this.emitted);
      this.emitted = this.pending.length;
    }
    return out;
  }

  end(): string {
    const keep = this.first || !isClosingOffer(this.pending, this.answer, this.message);
    const out = keep ? this.pending.slice(this.emitted) : '';
    if (!keep) this.suppressed++;
    this.pending = ''; this.emitted = 0;
    return out;
  }
}
