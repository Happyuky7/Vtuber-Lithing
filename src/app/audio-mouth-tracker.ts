import { ensureMicrophonePermission } from './android-microphone';

export class AudioMouthTracker {
  private stream?: MediaStream;
  private context?: AudioContext;
  private analyser?: AnalyserNode;
  private samples = new Uint8Array(256);
  private frequencies = new Uint8Array(128);
  private smoothed = 0;
  private noiseFloor = 0.012;
  private peak = 0.08;
  private speakingHold = 0;
  private lastSignal = 0;
  private source?: MediaStreamAudioSourceNode;
  // Vowel mouths (PNGTuber, experimental): a finer spectrum on a second analyser, only while wanted.
  private spectrumWanted = false;
  private spectrumAnalyser?: AnalyserNode;
  private spectrumData = new Float32Array(0);

  /** Device the running stream actually opened, or '' when stopped. */
  deviceId = '';

  /**
   * Opens the given input, falling back to the system default when it no
   * longer exists (unplugged, or ids reset). Resolves true on that fallback.
   */
  async start(deviceId: string): Promise<boolean> {
    this.stop();
    let fellBack = false;
    try {
      this.stream = await this.open(deviceId);
    } catch (error) {
      const missing = error instanceof DOMException && (error.name === 'OverconstrainedError' || error.name === 'NotFoundError');
      if (!deviceId || !missing) throw error;
      this.stream = await this.open('');
      fellBack = true;
    }
    this.deviceId = this.stream.getAudioTracks()[0]?.getSettings().deviceId ?? deviceId;
    this.context = new AudioContext({ latencyHint: 'interactive' });
    // Started without a recent click (avatar load, app start) the context is
    // created suspended and the analyser reads silence: the "mic not detected
    // on first load" case. Resume now and again on the next interaction.
    if (this.context.state === 'suspended') {
      void this.context.resume().catch(() => undefined);
      const resume = () => { void this.context?.resume().catch(() => undefined); };
      window.addEventListener('pointerdown', resume, { once: true });
      window.addEventListener('keydown', resume, { once: true });
    }
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.28;
    this.samples = new Uint8Array(this.analyser.fftSize);
    this.frequencies = new Uint8Array(this.analyser.frequencyBinCount);
    this.source = this.context.createMediaStreamSource(this.stream);
    this.source.connect(this.analyser);
    if (this.spectrumWanted) this.connectSpectrum();
    return fellBack;
  }

  private async open(deviceId: string): Promise<MediaStream> {
    await ensureMicrophonePermission();
    return navigator.mediaDevices.getUserMedia({
      video: false,
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        // Echo cancellation stays: without it the speakers feed back into the
        // mouth. Noise suppression and AGC go, because they work against this
        // class -- the first gates the onset of speech, and the second flattens
        // the very envelope being measured, which is what made the mouth feel
        // unresponsive on some inputs.
        echoCancellation: true,
        noiseSuppression: false,
        autoGainControl: false
      }
    });
  }

  /**
   * Asks for (or lets go of) the finer spectrum the PNGTuber's vowel mouths read. Kept across
   * restarts of the microphone; costs nothing while nobody wants it.
   */
  setSpectrumWanted(wanted: boolean): void {
    this.spectrumWanted = wanted;
    if (wanted) this.connectSpectrum();
    else this.disconnectSpectrum();
  }

  /**
   * The latest magnitude spectrum in dB (2048-point FFT: about 23 Hz per bin at 48 kHz), or
   * undefined while the microphone is off or nobody asked for it. The array is reused.
   */
  readSpectrum(): { db: Float32Array; hzPerBin: number } | undefined {
    if (!this.spectrumAnalyser || !this.context) return undefined;
    this.spectrumAnalyser.getFloatFrequencyData(this.spectrumData);
    return { db: this.spectrumData, hzPerBin: this.context.sampleRate / this.spectrumAnalyser.fftSize };
  }

  private connectSpectrum(): void {
    if (this.spectrumAnalyser || !this.context || !this.source) return;
    this.spectrumAnalyser = this.context.createAnalyser();
    this.spectrumAnalyser.fftSize = 2048;
    this.spectrumAnalyser.smoothingTimeConstant = 0.35;
    this.spectrumData = new Float32Array(this.spectrumAnalyser.frequencyBinCount);
    this.source.connect(this.spectrumAnalyser);
  }

  private disconnectSpectrum(): void {
    if (!this.spectrumAnalyser) return;
    try { this.source?.disconnect(this.spectrumAnalyser); } catch { /* already disconnected */ }
    this.spectrumAnalyser = undefined;
  }

  get running(): boolean {
    return this.analyser !== undefined;
  }

  /** Signal before the noise gate, for the level meter. */
  get signal(): number {
    return this.lastSignal;
  }

  /** Where the gate currently sits, on the same scale as `signal`. */
  get gate(): number {
    return this.noiseFloor * 1.85 + 0.0035;
  }

  /**
   * The mouth level for this frame. `delta` (seconds since the last call) keeps the envelope in
   * real time: the rates were tuned per frame at 60 FPS, and a phone drawing 30 FPS let the
   * peak fall half as fast (a lower level) and the mouth follow half as quickly.
   */
  update(sensitivity: number, delta = 1 / 60): number {
    if (!this.analyser) return 0;
    const frames = Math.min(6, Math.max(0.1, (Number.isFinite(delta) ? delta : 1 / 60) * 60));
    const rate = (perFrame: number) => 1 - Math.pow(1 - perFrame, frames);
    this.analyser.getByteTimeDomainData(this.samples);
    let sum = 0;
    for (const sample of this.samples) {
      const normalized = (sample - 128) / 128;
      sum += normalized * normalized;
    }
    const rms = Math.sqrt(sum / this.samples.length);
    this.analyser.getByteFrequencyData(this.frequencies);
    const sampleRate = this.context?.sampleRate ?? 48000;
    const hzPerBin = sampleRate / this.analyser.fftSize;
    const firstVoiceBin = Math.max(1, Math.floor(120 / hzPerBin));
    const lastVoiceBin = Math.min(this.frequencies.length - 1, Math.ceil(4000 / hzPerBin));
    let voiceEnergy = 0;
    for (let index = firstVoiceBin; index <= lastVoiceBin; index++) voiceEnergy += this.frequencies[index] / 255;
    voiceEnergy /= Math.max(1, lastVoiceBin - firstVoiceBin + 1);

    // Learn room noise only near the current floor, never while the user speaks.
    if (rms < this.noiseFloor * 2.4 + 0.006) this.noiseFloor += (rms - this.noiseFloor) * rate(0.015);
    this.noiseFloor = Math.min(0.06, Math.max(0.003, this.noiseFloor));
    const gate = this.noiseFloor * 1.85 + 0.0035;
    const signal = Math.max(rms, voiceEnergy * 0.22);
    this.lastSignal = signal;
    // Held about 4 frames at 60 FPS (67 ms) after the voice drops under the gate.
    if (signal > gate) this.speakingHold = 4;
    else this.speakingHold = Math.max(0, this.speakingHold - frames);
    this.peak = Math.max(signal, this.peak * Math.pow(0.992, frames), gate + 0.035);
    const range = Math.max(0.035, this.peak - gate);
    let level = Math.min(1, Math.max(0, (signal - gate) / range * sensitivity));
    if (!this.speakingHold && level < 0.12) level = 0;
    this.smoothed += (level - this.smoothed) * rate(level > this.smoothed ? 0.46 : 0.16);
    if (this.smoothed < 0.008) this.smoothed = 0;
    return this.smoothed;
  }

  stop(): void {
    this.stream?.getTracks().forEach((track) => track.stop());
    void this.context?.close();
    // The wish for a spectrum stays: the next start() connects it again.
    this.spectrumAnalyser = undefined;
    this.source = undefined;
    this.stream = undefined;
    this.context = undefined;
    this.analyser = undefined;
    this.deviceId = '';
    this.smoothed = 0;
    this.noiseFloor = 0.012;
    this.peak = 0.08;
    this.speakingHold = 0;
    this.lastSignal = 0;
  }
}
