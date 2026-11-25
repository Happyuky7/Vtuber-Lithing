export type StreamPlatform = 'twitch' | 'youtube' | 'test';
export type StreamEventType = 'redemption' | 'bits' | 'subscription' | 'gift' | 'follow' | 'raid' | 'superchat' | 'membership' | 'chat';

/** Platform-neutral event. `amount` carries the value rules compare against: point cost, bits, gifted subs, raid viewers, Super Chat amount or subscription months. */
export interface StreamEvent {
  platform: StreamPlatform;
  type: StreamEventType;
  user: string;
  amount: number;
  /** Channel-point reward title. */
  reward?: string;
  message?: string;
  currency?: string;
}

export type ConnectionStatus =
  | { state: 'idle' }
  | { state: 'authorizing'; userCode: string; verificationUri: string }
  | { state: 'connecting' }
  | { state: 'connected'; account: string }
  | { state: 'error'; message: string };

export interface ConnectionCallbacks {
  onEvent(event: StreamEvent): void;
  onStatus(status: ConnectionStatus): void;
  onWarning(message: string): void;
}

export const eventTypes: readonly StreamEventType[] = ['redemption', 'bits', 'subscription', 'gift', 'follow', 'raid', 'superchat', 'membership', 'chat'];
