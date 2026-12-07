/**
 * What quitting asks while Studio is busy (an export rendering, or a work being sent to the Community, either of which
 * quitting would stop): its message, its detail, and its two buttons, by the app's language.
 */
export const QUIT_BUSY_WORDS = {
  en: ['Promptcut is still working', 'An export or a share to the Community is running. Quitting now stops it, and it will have to start again.', 'Quit Anyway', 'Keep Working'],
};

/** The same, when Studio couldn't say whether it is busy. */
export const QUIT_UNSURE_WORDS = {
  en: ['Promptcut might be busy. Quit anyway?', 'Couldn’t tell if an export or a share to the Community is running. Quitting would stop it.', 'Quit Anyway', 'Keep Working'],
};
