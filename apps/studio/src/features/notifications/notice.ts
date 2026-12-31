import type { JSX } from '@solidjs/web';
import type { SketchIconName } from '../../shared/ui/SketchIcon';

/** Something the editor tells the user, as the feature that it is about describes it in its own folder. */
export type Notice = {
  /** What it is about: a later notice of the same `id` takes the place of this one, on the same card. */
  id: string;
  /**
   * How it shows and when it goes:
   * - `brief`: goes by itself once there was time to read it, such as what a command did;
   * - `hint`: the same, for why something did not work. There is one at a time;
   * - `error`: waits to be closed;
   * - `state`: pinned over the others for as long as it holds;
   * - `decision`: in the middle of the screen and in the way of everything else, until something is chosen.
   */
  kind: NoticeKind;
  title?: string;
  text: string;
  /** Of its kind by default. */
  icon?: SketchIconName;
  /** Of its kind by default. */
  tone?: NoticeTone;
  actions?: readonly NoticeAction[];
  /** How far something is. */
  progress?: { done: number; of: number };
  /** More than text and buttons, made once per card; keep the function the same while the notice changes. */
  body?: () => JSX.Element;
  /** Whether it can be put away unanswered. By default all but a state and a decision. */
  closable?: boolean;
  /** It was closed, ran out or gave way to another hint. What it was derived from can go with it. */
  onDismiss?: () => void;
  /** The `id` of the state whose end this tells: it takes the place of that, on the same card. */
  concludes?: string;
  /** Left out if the state it concludes never showed, as when that was over at once. */
  quiet?: true;
  /** The command it is about: the failure of one is told on the card that showed it at work. */
  about?: string;
  /** A state shows once it has held for this many milliseconds; one that is over sooner would only flicker. */
  after?: number;
  /** For a source that is followed: another value tells the notice anew, also after it was closed. */
  occasion?: unknown;
};

export type NoticeKind = 'brief' | 'hint' | 'error' | 'state' | 'decision';

/** What the color says: `good` it worked, `care` look here, `bad` it failed, `plain` no more than the words. */
export type NoticeTone = 'plain' | 'good' | 'care' | 'bad';

export type NoticeAction = {
  label: string;
  run: () => void;
  /** The one to choose if in doubt. */
  primary?: boolean;
  /** Shows in place of the label. */
  icon?: SketchIconName;
  title?: string;
  /** For a switch: whether it is on. */
  pressed?: boolean;
  disabled?: boolean;
  /** Whether the notice goes with it. By default all do but a state and a decision, which go once they no longer hold. */
  closes?: boolean;
};

/** What a feature has to tell, listed once by the host. `Context` is what of the host it reads. */
export type NoticeFamily<Context, Outcome = CommandOutcome> = {
  /** What holds now. It goes by itself once this no longer gives it. Reactive. */
  now?: (context: Context) => Notice | readonly Notice[] | undefined;
  /** What to say once a command has ended. */
  after?: (command: Outcome, context: Context) => Notice | undefined;
};

/** What of an ended command the families read. */
export type CommandOutcome = { id: string; params?: unknown; outcome: { status: string } };

/** `message`, such as one of the browser, with its full stop, for another sentence to follow. */
export function sentence(message: string) {
  return /[.!?…]$/.test(message) ? message : `${message}.`;
}

/** Whether `notice` goes by itself. */
export function runsOut({ kind }: Pick<Notice, 'kind'>) {
  return kind === 'brief' || kind === 'hint';
}

/** Whether it cannot wait until the pen is lifted. */
export function isUrgent({ kind }: Pick<Notice, 'kind'>) {
  return kind === 'error' || kind === 'decision';
}

/** Whether it goes when it is closed or one of its actions is taken; the others go once they no longer hold. */
export function goesWithAnswer({ kind }: Pick<Notice, 'kind'>) {
  return kind !== 'state' && kind !== 'decision';
}
