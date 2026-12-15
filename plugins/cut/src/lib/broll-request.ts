/** Context travels with the bounded reference, never in the user's editable notes. */
export const brollContext = 'Keep edits inside this section. Watch the surrounding shots and listen to the original audio first. Pick a detail unique to this material. Show what changes, how it works or what the viewer cannot see yet. Time the reveal to the words or action and return to the footage for the payoff. Preserve the original edit, speech, music and captions. Use the broll-animation skill for original motion.';

export function brollRequest(sound: boolean) {
  return {
    text: sound ? 'Make B-roll for this section with subtle sound effects.' : 'Make B-roll for this section. Picture only.',
    context: brollContext + (sound
      ? ' Use a quiet, physical sound where a visible action warrants one. Keep effects on separate tracks and leave important source sounds clear.'
      : ' Leave the soundtrack unchanged.'),
    send: true,
  };
}
