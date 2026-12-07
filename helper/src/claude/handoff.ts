/**
 * The first message of a conversation that takes over from another one. Claude cannot move a conversation between
 * Code Mode on and off, so the new one is pointed at the transcript of the one it continues. Null when the workspace
 * had no conversation to continue.
 */
export function handoffPrompt(sessionId: string | null, transcript: string | null, codeMode: boolean): string | null {
  if (!sessionId) return null;
  const where = transcript ? `Its transcript is ${transcript}.` : 'Its transcript is the file named after that id under ~/.claude/projects.';
  return [
    `This conversation continues an earlier one in this workspace, Claude session ${sessionId}.`,
    `It ran with Code Mode ${codeMode ? 'off' : 'on'}, and this one runs with Code Mode ${codeMode ? 'on' : 'off'}, so it could not be resumed here.`,
    where,
    'Read the end of that transcript to recover the goal, what was done and what is still open.',
    'Tell me in a few lines where things stand, then wait for me. Change nothing until I answer.',
  ].join(' ');
}
