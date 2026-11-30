export const APP_VERSION = '1.1.1-beta.1';
/** 'beta' for a pre-release (the version carries it, such as 1.1.1-beta.1), else 'stable'. */
export const APP_RELEASE_CHANNEL: 'stable' | 'beta' = APP_VERSION.includes('-') ? 'beta' : 'stable';
export const APP_VERSION_LABEL = `v${APP_VERSION}`;
