import { fuzzyRank } from '../lib/fuzzy';
import type { Prompt, SlashCommand } from '../protocol/workspace';

/** Something a loop step can be picked from: a saved prompt, or a slash command or skill of the loop's folder. */
export interface StepChoice {
  kind: 'prompt' | 'command';
  /** A prompt's first line, or `/name` for a command. */
  label: string;
  /** A prompt's section, or a command's description. */
  hint: string;
  /** The step's text when chosen. */
  text: string;
}

/** How a step reads in the Simple view: as the choice it came from, or as custom text. */
export interface StepDescription {
  label: string;
  hint: string;
  custom: boolean;
}

const MAX_LABEL = 72;
const MAX_RESULTS = 30;

const firstLine = (text: string): string => {
  const line =
    text
      .split('\n')
      .find((part) => part.trim())
      ?.trim() ?? '';
  return line.length > MAX_LABEL ? `${line.slice(0, MAX_LABEL - 1)}…` : line;
};

/** The choices a step can be picked from: the prompts as they are, then the commands and skills. */
export function stepChoices(prompts: readonly Prompt[], commands: readonly SlashCommand[]): StepChoice[] {
  return [
    ...prompts.map((prompt): StepChoice => ({ kind: 'prompt', label: firstLine(prompt.text), hint: prompt.section, text: prompt.text })),
    ...commands.map(
      (command): StepChoice => ({
        kind: 'command',
        label: `/${command.name}`,
        hint: command.description || (command.kind === 'skill' ? 'Skill' : 'Command'),
        text: `/${command.name}`,
      }),
    ),
  ];
}

/** The choices that match `query`, best first and capped; all of them, in order, when the query is empty. */
export function rankChoices(query: string, choices: readonly StepChoice[]): StepChoice[] {
  return fuzzyRank(query, choices, (choice) => `${choice.label} ${choice.hint}`)
    .slice(0, MAX_RESULTS)
    .map((ranked) => ranked.item);
}

/**
 * Which choice a step's text is: a prompt by its whole text, or a command by the `/name` it starts with (its
 * arguments may follow). Anything else is custom text, labelled by its first line.
 */
export function describeStep(text: string, choices: readonly StepChoice[]): StepDescription {
  const trimmed = text.trim();
  const prompt = choices.find((choice) => choice.kind === 'prompt' && choice.text.trim() === trimmed);
  if (prompt) return { label: prompt.label, hint: prompt.hint, custom: false };
  const name = /^\/([\w:-]+)(?:\s|$)/.exec(trimmed)?.[1];
  const command = name ? choices.find((choice) => choice.kind === 'command' && choice.text === `/${name}`) : undefined;
  if (command) return { label: command.label, hint: command.hint, custom: false };
  return { label: firstLine(trimmed) || 'Empty step', hint: 'Custom', custom: true };
}
