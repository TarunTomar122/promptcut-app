const VIDEO = /\.(mp4|mov|m4v|mkv|webm|avi|mts|m2ts|hevc|3gp)$/i;
const PICTURE = /\.(jpe?g|png|webp|heic|heif|gif|tiff?|bmp|avif)$/i;
const AUDIO = /\.(mp3|m4a|wav|aac|aiff?|flac|ogg|opus)$/i;
export type Kind = 'video' | 'picture' | 'sound';
/** What a file is, by its type or else its ending. Videos first: an .mp4 song is still offered as a video. */
export const kindOf = (f: File): Kind | null => f.size === 0 ? null
  : f.type.startsWith('video/') || VIDEO.test(f.name) ? 'video'
    : f.type.startsWith('image/') || PICTURE.test(f.name) ? 'picture'
      : f.type.startsWith('audio/') || AUDIO.test(f.name) ? 'sound' : null;
export const fileKey = (file: File) => `${file.name}:${file.size}:${file.lastModified}`;
