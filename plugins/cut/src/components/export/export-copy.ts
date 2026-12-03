/**
 * The export dialog's own words, in a creator's language: the share-sheet layout (destination cards, the Advanced
 * disclosure, the plain summary) and the few older phrases said more simply here. Studio speaks English only
 * (studio/ui/src/i18n), so these live beside the dialog rather than in the plugin's word list.
 */
export const EXPORT_COPY = {
  destinationTitle: 'Where is it going?',
  videoDesc: 'Pick a destination and the size, shape and frame rate are set for you.',
  /* the preset cards */
  cardOriginal: 'Original',
  cardOriginalSub: 'your project’s shape',
  cardYoutube: 'YouTube & X',
  cardX: 'X / Twitter',
  cardVertical: 'Shorts / Reels',
  cardCustom: 'Custom',
  cardCustomSub: 'Your own settings',
  /* the plain summary of what comes out */
  summaryTitle: 'You’ll get',
  summaryPicture: 'Picture',
  summarySound: 'Sound',
  summarySubtitles: 'Subtitles',
  soundOff: 'No sound',
  loudnessLabel: 'Loudness',
  loudnessStandard: 'standard',
  loudnessPodcast: 'podcast',
  loudnessBroadcast: 'broadcast',
  loudnessAsMixed: 'as mixed',
  subtitlesBurned: 'Burned into the picture',
  subtitlesNotBurned: 'Not burned in',
  subtitlesDrawn: 'Caption tracks are part of the picture',
  subtitlesFile: '+ {format} file',
  summaryCovers: '{n} picture{s}, saved beside the video',
  /* the disclosure */
  advanced: 'Advanced',
  advancedHintVideo: 'Format, shape, resolution, frame rate, sound, subtitles, covers',
  advancedHintRender: 'Render speed',
  advancedHintShare: 'Share',
  allPresets: 'All presets',
  allPresetsHint: 'TikTok, Instagram, LinkedIn, 4K and more.',
  videoFormat: 'Format',
  shape: 'Shape',
  loudnessHint: 'Evens out the whole video’s volume. Standard (-14) suits YouTube and social media, -16 podcasts, -23 broadcast TV.',
  loudnessChoiceStandard: 'Standard · -14',
  loudnessChoicePodcast: 'Podcast · -16',
  loudnessChoiceBroadcast: 'Broadcast · -23',
  renderSpeed: 'Render speed',
  renderSpeedHint: 'How many parts of the video render at once. Auto picks what this computer handles well; higher can be faster but uses more memory.',
  share: 'Share',
  shareHint: 'Post the finished film to the Promptcut community.',
  /* the footer */
  estimate: '≈ {size}',
  otherFormats: 'Other formats',
  /* the side list, said simply */
  destHint: {
    video: 'MP4 for YouTube, X, Shorts and Reels',
    nle: 'Keep editing in {app}, Premiere, Final Cut or Resolve',
    alpha: 'Overlays with a see-through background',
    gif: 'A short looping clip',
    audio: 'The soundtrack, or each sound on its own',
    subtitles: 'Caption files or a transcript',
    images: 'Stills, slides or a PDF',
    project: 'The whole project, to hand on',
  } as Record<string, string>,
} as const;

/** The loudness said plainly: "standard (-14 LUFS)"; `null` is the film as mixed. */
export function loudnessName(lufs: number | null): string {
  if (lufs == null) return EXPORT_COPY.loudnessAsMixed;
  const name = lufs === -14 ? EXPORT_COPY.loudnessStandard : lufs === -16 ? EXPORT_COPY.loudnessPodcast : lufs === -23 ? EXPORT_COPY.loudnessBroadcast : '';
  return name ? `${name} (${lufs} LUFS)` : `${lufs} LUFS`;
}
