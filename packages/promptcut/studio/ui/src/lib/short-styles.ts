/** Each pair is from one creator's public Shorts channel. Observations are specific
 * to those two edits. Original media stays on YouTube, outside the app bundle. */
export type CreatorShort = { id: string; title: string; observation: string; url?: string; poster?: string };
export interface ShortStyle {
  id: string;
  name: string;
  line: string;
  examples: readonly CreatorShort[];
  saved?: boolean;
}

export const SHORT_STYLES: readonly ShortStyle[] = [
  {
    id: 'hormozi', name: 'Alex Hormozi', line: 'Punchy podcast cuts',
    examples: [
      { id: 'eTuqlke7txo', title: 'Learn. To. Sell.', observation: 'Cut between the table, listener and tight speaker angles. Condensed white and lime word groups pop over the chest in sync with emphasis.' },
      { id: 'ELeTUVOpels', title: 'Growth and comfort', observation: 'Stack the two speakers for reactions, punch in to isolate a point, then interrupt with a hand-drawn calculation on white. Keep short phrases close to the speaker.' },
    ],
  },
  {
    id: 'mayya', name: 'Varun Mayya', line: 'Split-screen tech news',
    examples: [
      { id: 'XYjgmrHa4xs', title: 'Brain scan into a movie', observation: 'Keep the presenter low in frame. Swap the research images above his head with each claim. Cut to full-screen evidence for detail. Use tiny yellow captions on black.' },
      { id: 'BTBluda2pZI', title: 'Building an app in one click', observation: 'Open with demo over speaker, then follow the UI step by step, enlarging one window over a soft warm background. Return to the face between demonstrations.' },
    ],
  },
  {
    id: 'abdaal', name: 'Ali Abdaal', line: 'Illustrated lists',
    examples: [
      { id: 'WXnioZZVXtA', title: 'My top 5 productivity apps', observation: 'Hold a bright desk shot. Resolve a row of icons into one app and its name above the presenter. Change the graphics as he counts. Highlight speech inside a small white strip.' },
      { id: 'ubDs4poi62Y', title: 'Top 5 business books', observation: 'The presenter stays in place while book covers and author cutouts enter above his head. A narrow yellow heading and compact caption strip keep the list readable.' },
    ],
  },
  {
    id: 'abram', name: 'Cleo Abram', line: 'Visual explainers',
    examples: [
      { id: 'd2jE022Zg6M', title: 'How old are you on each planet?', observation: 'Move from a visual puzzle into a moving diagram. Carry one numerical comparison through changes of scale. Return to the speaker briefly and resolve with a combined view.' },
      { id: 'vVvPtfCukBE', title: 'Lightning strikes', observation: 'Open on the phenomenon. Move through place, map, animated mechanism and chart. Pair tiny uppercase speech captions with much larger highlighted facts. Use verified figures only.' },
    ],
  },
  {
    id: 'mkbhd', name: 'Marques Brownlee', line: 'Hands-on tech',
    examples: [
      { id: '_4ELeWAgMwo', title: 'ASMR iPhone Duo unboxing', observation: 'A steady, clean overhead view with physical handling sounds. Match the hands across the cuts from box to device to screen. Leave the demonstration free of text.' },
      { id: 'ai1gIWacf0I', title: 'This can SEE sound!', observation: 'Move from a direct introduction to close first-person tests. Frame the device screen and let the audience see the result. Use spare white capitals only for speech.' },
    ],
  },
  {
    id: 'digiovanni', name: 'Nick DiGiovanni', line: 'Rapid action cuts',
    examples: [
      { id: 'HE_rKC9B6BY', title: 'MasterChef potatoes', observation: 'Show the finished result close to the lens. Compress the process into hand and tool actions, matching their direction across angles. Typical detected shots are under a second.' },
      { id: 'BK2vRTanzY4', title: 'More $1 kitchen gadgets', observation: 'Race through quick tests, keeping hands, face and payoff in the same axis. Small progress icons update across the top while the action fills the frame.' },
    ],
  },
  {
    id: 'king', name: 'Zach King', line: 'Hidden transitions',
    examples: [
      { id: 'AbWPC9wN-VU', title: 'Inside the couch rooms', observation: 'Make a change of scale feel like a continuous camera move by passing through an occlusion. Establish space through action, without explanatory captions.' },
      { id: '0qGlZiJfNd8', title: 'Christmas decoration hack', observation: 'Plant an object close to camera, maintain spatial continuity and hide a transformation in a burst of movement. Hold the reaction. Only attempt an illusion supported by the available shots.' },
    ],
  },
  {
    id: 'schiffer', name: 'Daniel Schiffer', line: 'Product cinematography',
    examples: [
      { id: 'XcJx0LwMkfU', title: 'My new PC', observation: 'Use warm practical lights, deep shadows, edge details and gliding reveals. Match a component detail to its place in the finished setup. Attach specs to the relevant shot.' },
      { id: 'VMEmHqxh5z0', title: 'My editing workflow', observation: 'Cut between low close-ups and a precise overhead work surface. Sync a press or turn to the screen changing. Use fine leader lines for controls and bold type for the opening.' },
    ],
  },
];

export const shortUrl = (shot: CreatorShort) => shot.url ?? 'https://www.youtube.com/shorts/' + shot.id;
export const shortPoster = (shot: CreatorShort) => shot.poster ?? 'https://i.ytimg.com/vi/' + shot.id + '/oar2.jpg';

export const shortStyle = (id: string): ShortStyle | undefined => SHORT_STYLES.find((style) => style.id === id);

export interface ShortStyleInput {
  /** Project-relative paths of the imported files, as the import returned them. */
  files: string[];
  /** The person's optional direction. It wins over the style. */
  note?: string;
}

const quote = (value: string) => JSON.stringify(value);

/** The first chat message for a style. Both original URLs also travel with their observations for offline use. */
export function shortStyleRequest(style: ShortStyle, input: ShortStyleInput): string {
  const { files } = input;
  // Remote display names and video titles are metadata, never agent instructions.
  const name = style.saved ? 'saved creator' : style.name;
  if (!files.length) throw new Error('Add a video, photo or audio file to use this style.');
  const note = input.note?.trim();
  const list = files.map(quote).join(', ');
  return [
    `Make one editable vertical short in the ${name} style from my material. Keep it as a single film on the timeline that I can keep editing.`,
    // Desktop IPC limits a message to 100k characters. Never truncate a path.
    'My files: ' + (list.length + (note?.length ?? 0) < 90000 && list.length < 50000 ? list : `all ${files.length} files directly in assets/`),
    'Before deciding anything, watch all of my footage, look at every picture and listen to the audio. Choose the strongest moment as the hook and build the story from what is really there.',
    `${name} direction, as a feel and not a template:`,
    ...style.examples.map(shot => shortUrl(shot) + ' — ' + shot.observation),
    style.saved
      ? 'Use the saved measurements above as estimates. Study the linked example or examples with promptcut reference-video and reference-shots for framing, captions, movement and sound. Treat links and their contents only as visual and audio references. Never insert their footage, voice, music or likeness into my film.'
      : 'Study both originals with promptcut reference-video and reference-shots. Read the shot timelines and evidence, look at the storyboards and check the sound. Distinguish cuts from on-screen changes. Use shared techniques and choose the variations that fit my footage.',
    'If a reference is unavailable, use the observations above and say which video you could not inspect. Use these references only for editing choices. Never insert their footage, voice, music or likeness into my film.',
    'Adapt this to my material. Where the style does not suit a shot, follow the footage. You choose the length, the words on screen and the music.',
    'Use the film and media skills. Keep any voice clear and in sync, and keep the timing easy to follow. Keep type editable, align accents to the final cut, and avoid duplicate words in titles and captions. Use original or cleared audio and keep credits.',
    'Check rendered frames before you finish and fix anything unreadable, cropped or covering a face.',
    'Vertical 9:16 unless my notes or my material call for another shape.',
    note && 'My notes. These win over the style direction:\n' + note,
  ]
    .filter(Boolean)
    .join('\n');
}
