export const APP_VERSION = '1.1.0';
export const APP_RELEASE_CHANNEL: 'stable' | 'beta' = 'stable';
export const APP_VERSION_LABEL = APP_RELEASE_CHANNEL === 'stable' ? `v${APP_VERSION}` : `v${APP_VERSION}-${APP_RELEASE_CHANNEL}`;
