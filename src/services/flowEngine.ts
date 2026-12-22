import { personalize } from './broadcast.service';

/**
 * Conversation flow engine (ported in spirit from MicroLearn's flow builder).
 * Pure and deterministic: `advance` takes the flow's steps, where the learner is and what they
 * just typed, and returns what to say and where they are now. No I/O, so it is fully unit tested.
 *
 * Step types: message (say something), ask (wait for free text, optionally validated, saved
 * under a key), choice (wait for one of 2-5 options, by number or by text), handoff (open a
 * "talk to a person" request and end). The flow ends after its last step.
 */
export const FLOW_LIMITS = {
  stepsMax: 30,
  textMax: 900,
  nameMax: 80,
  keywordsMax: 10,
  keywordMax: 30,
  optionsMin: 2,
  optionsMax: 5,
  optionLabelMax: 60,
  keyMax: 30,
} as const;

export type AskValidation = 'text' | 'number' | 'email' | 'phone';

export type FlowStep =
  | { type: 'message'; text: string }
  | { type: 'ask'; text: string; saveAs: string; validate?: AskValidation }
  | { type: 'choice'; text: string; saveAs: string; options: string[] }
  | { type: 'handoff'; text?: string };

export interface FlowSessionState {
  stepIndex: number;
  answers: Record<string, string>;
}

export interface FlowAdvance {
  messages: string[];
  state: FlowSessionState;
  done: boolean;
  handoff: boolean;
}

/** Ways a learner asks for a person. */
export const HUMAN_WORDS = new Set(['human', 'agent', 'person', 'talk to a person', 'talk to a human', 'talk to someone', 'speak to a person']);

/** Words that already mean something to the bot; a flow may not claim them. */
export const RESERVED_KEYWORDS = new Set([
  ...HUMAN_WORDS,
  'exit',
  'link',
  'web',
  'website',
  'courses', 'course', 'start', 'next', 'pause', 'resume', 'progress', 'certificate',
  'stop', 'stopall', 'unsubscribe', 'cancel', 'end', 'quit', 'unstop', 'subscribe',
  'resubscribe', 'help', 'human', 'agent', 'bot', 'menu', 'a', 'b', 'c', 'd', '1', '2',
  'begin', 'start_course', 'hi', 'hello', 'hey', 'hola', 'namaste',
]);

export const normalizeKeyword = (text: string): string =>
  text
    .trim()
    .replace(/[\s!.?,]+$/u, '')
    .replace(/\s+/gu, ' ')
    .toLowerCase();

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u;

/** Validate and tidy one free-text answer. Returns an error message for the learner, or the value. */
export function checkAnswer(raw: string, kind: AskValidation): { ok: true; value: string } | { ok: false; error: string } {
  const value = raw.trim();
  if (!value) return { ok: false, error: 'Please type your answer.' };
  if (value.length > 500) return { ok: false, error: 'That is a bit long. Please shorten it.' };
  if (kind === 'number') {
    return /^-?\d+([.,]\d+)?$/u.test(value)
      ? { ok: true, value: value.replace(',', '.') }
      : { ok: false, error: 'Please reply with a number, for example 25.' };
  }
  if (kind === 'email') {
    return EMAIL.test(value) ? { ok: true, value: value.toLowerCase() } : { ok: false, error: 'That does not look like an email address. Please try again.' };
  }
  if (kind === 'phone') {
    const digits = value.replace(/[\s\-().]/gu, '');
    return /^\+?\d{7,15}$/u.test(digits) ? { ok: true, value: digits } : { ok: false, error: 'Please reply with a phone number, for example +919876543210.' };
  }
  return { ok: true, value };
}

/** Validation of a flow definition as typed by staff. Returns a list of plain-English problems. */
export function validateFlow(name: string, keywords: string[], steps: unknown): string[] {
  const problems: string[] = [];
  if (!name.trim()) problems.push('Give the flow a name.');
  else if (name.trim().length > FLOW_LIMITS.nameMax) problems.push(`The name can be at most ${FLOW_LIMITS.nameMax} characters.`);
  if (keywords.length > FLOW_LIMITS.keywordsMax) problems.push(`A flow can have at most ${FLOW_LIMITS.keywordsMax} keywords.`);
  for (const k of keywords) {
    if (!k) problems.push('A keyword cannot be empty.');
    else if (k.length > FLOW_LIMITS.keywordMax) problems.push(`Keyword "${k.slice(0, 12)}…" is longer than ${FLOW_LIMITS.keywordMax} characters.`);
    else if (RESERVED_KEYWORDS.has(k)) problems.push(`"${k}" is already used by the bot. Choose another keyword.`);
  }
  if (!Array.isArray(steps)) return [...problems, 'Steps must be a list.'];
  if (steps.length === 0) problems.push('Add at least one step.');
  if (steps.length > FLOW_LIMITS.stepsMax) problems.push(`A flow can have at most ${FLOW_LIMITS.stepsMax} steps.`);
  const keys = new Set<string>();
  steps.slice(0, FLOW_LIMITS.stepsMax).forEach((raw, i) => {
    const n = i + 1;
    const step = raw as Record<string, unknown>;
    const text = typeof step['text'] === 'string' ? step['text'].trim() : '';
    const type = step['type'];
    if (type !== 'message' && type !== 'ask' && type !== 'choice' && type !== 'handoff') {
      problems.push(`Step ${n}: unknown step type.`);
      return;
    }
    if (type !== 'handoff' && !text) problems.push(`Step ${n}: write the message.`);
    if (text.length > FLOW_LIMITS.textMax) problems.push(`Step ${n}: the message is longer than ${FLOW_LIMITS.textMax} characters.`);
    if (type === 'ask' || type === 'choice') {
      const key = typeof step['saveAs'] === 'string' ? step['saveAs'].trim() : '';
      if (!/^[a-z][a-z0-9_]{0,29}$/u.test(key)) problems.push(`Step ${n}: the answer name must be lower-case letters, digits or _ (for example "city").`);
      else if (keys.has(key)) problems.push(`Step ${n}: the answer name "${key}" is used twice.`);
      else keys.add(key);
    }
    if (type === 'ask' && step['validate'] !== undefined && !['text', 'number', 'email', 'phone'].includes(String(step['validate']))) {
      problems.push(`Step ${n}: unknown answer type.`);
    }
    if (type === 'choice') {
      const options = step['options'];
      if (!Array.isArray(options) || options.length < FLOW_LIMITS.optionsMin || options.length > FLOW_LIMITS.optionsMax) {
        problems.push(`Step ${n}: give ${FLOW_LIMITS.optionsMin} to ${FLOW_LIMITS.optionsMax} options.`);
      } else {
        const labels = options.map((o) => String(o).trim());
        if (labels.some((l) => !l || l.length > FLOW_LIMITS.optionLabelMax)) problems.push(`Step ${n}: options must be 1 to ${FLOW_LIMITS.optionLabelMax} characters.`);
        if (new Set(labels.map((l) => l.toLowerCase())).size !== labels.length) problems.push(`Step ${n}: options must be different.`);
      }
    }
    if (type === 'handoff' && i !== steps.length - 1) problems.push(`Step ${n}: "talk to a person" must be the last step.`);
  });
  return problems;
}

/** Clean a validated definition (trim, drop unknown fields). */
export function cleanSteps(steps: FlowStep[]): FlowStep[] {
  return steps.map((s): FlowStep => {
    switch (s.type) {
      case 'message':
        return { type: 'message', text: s.text.trim() };
      case 'ask':
        return { type: 'ask', text: s.text.trim(), saveAs: s.saveAs.trim(), validate: s.validate ?? 'text' };
      case 'choice':
        return { type: 'choice', text: s.text.trim(), saveAs: s.saveAs.trim(), options: s.options.map((o) => o.trim()) };
      case 'handoff':
        return { type: 'handoff', ...(s.text?.trim() ? { text: s.text.trim() } : {}) };
    }
  });
}

const choicePrompt = (step: Extract<FlowStep, { type: 'choice' }>, name: string): string =>
  `${personalize(step.text, name)}\n\n${step.options.map((o, i) => `${i + 1}. ${o}`).join('\n')}\n\nReply with the number.`;

/** Run from `state.stepIndex` until the flow waits for the learner or ends. */
function run(steps: FlowStep[], state: FlowSessionState, name: string, messages: string[]): FlowAdvance {
  let index = state.stepIndex;
  while (index < steps.length) {
    const step = steps[index] as FlowStep;
    if (step.type === 'message') {
      messages.push(personalize(step.text, name));
      index++;
    } else if (step.type === 'ask') {
      messages.push(personalize(step.text, name));
      return { messages, state: { stepIndex: index, answers: state.answers }, done: false, handoff: false };
    } else if (step.type === 'choice') {
      messages.push(choicePrompt(step, name));
      return { messages, state: { stepIndex: index, answers: state.answers }, done: false, handoff: false };
    } else {
      if (step.text) messages.push(personalize(step.text, name));
      return { messages, state: { stepIndex: steps.length, answers: state.answers }, done: true, handoff: true };
    }
  }
  return { messages, state: { stepIndex: steps.length, answers: state.answers }, done: true, handoff: false };
}

/** Begin a flow for a learner. */
export function startFlow(steps: FlowStep[], name = ''): FlowAdvance {
  return run(steps, { stepIndex: 0, answers: {} }, name, []);
}

/** Feed the learner's reply into the step the flow is waiting on. */
export function advanceFlow(steps: FlowStep[], state: FlowSessionState, input: string, name = ''): FlowAdvance {
  const step = steps[state.stepIndex];
  if (!step || step.type === 'message' || step.type === 'handoff') {
    return run(steps, state, name, []); // nothing was waiting: just continue
  }
  if (step.type === 'ask') {
    const checked = checkAnswer(input, step.validate ?? 'text');
    if (!checked.ok) return { messages: [checked.error], state, done: false, handoff: false };
    const answers = { ...state.answers, [step.saveAs]: checked.value };
    return run(steps, { stepIndex: state.stepIndex + 1, answers }, name, []);
  }
  const typed = normalizeKeyword(input);
  const byNumber = /^\d+$/u.test(typed) ? Number(typed) - 1 : -1;
  const index = byNumber >= 0 ? byNumber : step.options.findIndex((o) => o.toLowerCase() === typed);
  const picked = step.options[index];
  if (picked === undefined) {
    return {
      messages: [`Please reply with a number from 1 to ${step.options.length}.`],
      state,
      done: false,
      handoff: false,
    };
  }
  const answers = { ...state.answers, [step.saveAs]: picked };
  return run(steps, { stepIndex: state.stepIndex + 1, answers }, name, []);
}
