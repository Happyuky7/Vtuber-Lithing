import { describe, expect, it } from 'vitest';
import { translator } from '../src/locales';
import { cameraBusyMessage, cameraUsersCheckResult, cameraUserTip, classifyCameraError, describeCameraUsers, relevantCameraUsers, type CameraUser, type CameraUsersReport } from '../src/app/camera-users';

const t = translator('en');

function domError(name: string, message = ''): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

const obs: CameraUser = { name: 'OBS Studio', process: 'obs64.exe', pid: 42, kind: 'obs' };
const zoom: CameraUser = { name: 'Zoom', process: 'Zoom.exe', pid: 7, kind: 'call' };
const webview: CameraUser = { name: 'An app built on Microsoft Edge WebView2', process: 'msedgewebview2.exe', pid: 9, kind: 'webview' };

describe('Camera in use: which errors mean another app holds the camera', () => {
  it('web engine: NotReadableError, TrackStartError and AbortError are busy', () => {
    expect(classifyCameraError(domError('NotReadableError', 'Could not start video source'))).toBe('busy');
    expect(classifyCameraError(domError('TrackStartError'))).toBe('busy');
    expect(classifyCameraError(domError('AbortError', 'Starting videoinput failed'))).toBe('busy');
    expect(classifyCameraError(domError('Error', 'Could not start video source'))).toBe('busy');
  });

  it('native engine: busy device texts and Windows codes are busy', () => {
    expect(classifyCameraError(new Error('camera: Could not open device: Device or resource busy (os error 16)'))).toBe('busy');
    expect(classifyCameraError(new Error('camera: failed to open stream: 0xC00D3704'))).toBe('busy');
    expect(classifyCameraError('camera: The process cannot access the file because it is being used by another process. (os error 32)')).toBe('busy');
    expect(classifyCameraError(new Error('camera: Could not open device 0'))).toBe('maybe');
  });

  it('permission, missing cameras and refused modes are not about another app', () => {
    expect(classifyCameraError(domError('NotAllowedError', 'Permission denied'))).toBe('other');
    expect(classifyCameraError(domError('NotFoundError', 'Requested device not found'))).toBe('other');
    expect(classifyCameraError(domError('OverconstrainedError'))).toBe('other');
    expect(classifyCameraError(new Error('No camera found by the native tracker.'))).toBe('other');
    expect(classifyCameraError(new Error('no models in the resources'))).toBe('other');
    expect(classifyCameraError(new Error('Something else'))).toBe('other');
  });
});

describe('Camera in use: advice per app', () => {
  it('picks the tip for each kind, with a fallback', () => {
    expect(cameraUserTip('obs')).toBe('cameraUsersTipObs');
    expect(cameraUserTip('call')).toBe('cameraUsersTipCall');
    expect(cameraUserTip('browser')).toBe('cameraUsersTipBrowser');
    expect(cameraUserTip('vtuber')).toBe('cameraUsersTipVtuber');
    expect(cameraUserTip('effects')).toBe('cameraUsersTipEffects');
    expect(cameraUserTip('streaming')).toBe('cameraUsersTipStreaming');
    expect(cameraUserTip('webview')).toBe('cameraUsersTipOther');
    expect(cameraUserTip('something new')).toBe('cameraUsersTipOther');
  });

  it('names the app and fills it into the tip', () => {
    const [line] = describeCameraUsers([zoom], t);
    expect(line.startsWith('Zoom is using the camera: ')).toBe(true);
    expect(line).toContain('in Zoom');
    expect(line).not.toContain('{name}');
    expect(describeCameraUsers([obs], t)[0]).toContain('virtual camera');
    // No friendly name: the program's file name.
    expect(describeCameraUsers([{ name: '', process: 'Recorder.exe', kind: 'other' }], t)[0]).toContain('Recorder.exe is using the camera');
  });

  it('leaves a web view out while this app has the camera open (it may be this app)', () => {
    const report: CameraUsersReport = { supported: true, users: [zoom, webview] };
    expect(relevantCameraUsers(report, true)).toEqual([zoom]);
    expect(relevantCameraUsers(report, false)).toEqual([zoom, webview]);
    expect(relevantCameraUsers({ supported: false, users: [zoom] }, false)).toEqual([]);
    expect(relevantCameraUsers(undefined, false)).toEqual([]);
  });

  it('after a failed start: the apps, the generic advice, or the original error', () => {
    const found = cameraBusyMessage('busy', { supported: true, users: [obs, zoom] }, t)!;
    expect(found).toContain('OBS Studio is using the camera');
    expect(found).toContain(' · Zoom is using the camera');
    expect(cameraBusyMessage('busy', { supported: true, users: [] }, t)).toContain(t('cameraUsersNoneFound'));
    expect(cameraBusyMessage('busy', undefined, t)).toContain(t('cameraUsersBusy'));
    // Unsure errors only change when an app was found.
    expect(cameraBusyMessage('maybe', { supported: true, users: [] }, t)).toBeUndefined();
    expect(cameraBusyMessage('maybe', { supported: true, users: [zoom] }, t)).toContain('Zoom');
    expect(cameraBusyMessage('other', { supported: true, users: [zoom] }, t)).toBeUndefined();
  });

  it('the one-click check', () => {
    expect(cameraUsersCheckResult({ supported: false, users: [] }, false, t)).toBe(t('cameraUsersUnsupported'));
    expect(cameraUsersCheckResult({ supported: true, users: [] }, false, t)).toBe(t('cameraUsersNone'));
    expect(cameraUsersCheckResult({ supported: true, users: [webview] }, true, t)).toBe(t('cameraUsersNoneOthers'));
    expect(cameraUsersCheckResult({ supported: true, users: [zoom] }, true, t)).toContain('Zoom is using the camera');
  });
});
