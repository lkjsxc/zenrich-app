/**
 * The volume of one university tab, as a master level over every sound its
 * pages make. The desktop app runs this at the start of every document and
 * frame of a tab, in the page's own world (src-tauri/src/browser.rs).
 *
 * No engine Zenrich uses offers a volume per tab, so the page keeps its own
 * volumes and what is heard is the page's volume times the tab's level:
 * - video and audio elements: the page reads and writes its own value;
 * - Web Audio: what goes to the speakers passes one gain per context;
 * - speech: like the elements.
 * The page can still change its own volume; it cannot be louder than the tab.
 */
export type SetTabVolume = ((level?: number) => void) & {
  /** An element of this window is played through Web Audio. */
  route?: (element: unknown) => void;
};
type Win = Window & typeof globalThis;

/** Set on a window that has it, so that a level never counts twice. */
export const INSTALLED = Symbol.for("zenrich.tabVolume");
/** The desktop app's level, when it came before this script. */
const EARLY = Symbol.for("zenrich.tabVolume.early");
const MESSAGE = "zenrichTabVolume";
const CLOSE = 1e-4;

/** Never on a sign-in page, nor in a frame inside one. */
export function isSignIn(host: string, path: string) {
  return (
    ["account.nicovideo.jp", "auth.zenid.jp", "zenid.jp"].includes(host) ||
    (host === "zen.ac.jp" && path.startsWith("/mypage_login"))
  );
}
function excluded(win: Win) {
  const { hostname, pathname, ancestorOrigins } = win.location;
  if (isSignIn(hostname, pathname)) return true;
  return [...(ancestorOrigins ?? [])].some((origin) => {
    try {
      // An ancestor's path is not known: zen.ac.jp has a sign-in page.
      const { hostname } = new URL(origin);
      return hostname === "zen.ac.jp" || isSignIn(hostname, "");
    } catch {
      return false;
    }
  });
}

/** Objects still in use, without keeping them alive. */
function living<T extends object>() {
  const known = new WeakSet<T>(),
    refs = new Set<WeakRef<T>>();
  return {
    add(value: T) {
      if (known.has(value)) return;
      known.add(value);
      refs.add(new WeakRef(value));
    },
    each(use: (value: T) => void) {
      for (const ref of refs) {
        const value = ref.deref();
        if (value) use(value);
        else refs.delete(ref);
      }
    },
  };
}

type Call = (native: Function, self: any, args: any[]) => unknown;
const call = Reflect.apply;
/** Replace a method; the proxy keeps its name and length. */
function method(owner: object | undefined, name: string, handle: Call) {
  const found = owner && Object.getOwnPropertyDescriptor(owner, name);
  if (!found || typeof found.value !== "function") return;
  Object.defineProperty(owner, name, {
    ...found,
    value: new Proxy(found.value, { apply: handle }),
  });
}
/** Run `after` when the page sets this property. */
function onSet(
  owner: object | undefined,
  name: string,
  after: (self: any) => void,
) {
  const found = owner && Object.getOwnPropertyDescriptor(owner, name);
  if (!found?.set) return;
  Object.defineProperty(owner, name, {
    ...found,
    set: new Proxy(found.set, {
      apply(native, self, args) {
        call(native, self, args);
        after(self);
      },
    }),
  });
}

/**
 * A `volume` the page sees as its own while the real one is scaled.
 * `whole` tells which objects are scaled elsewhere.
 */
function scaled<T extends object>(
  owner: object | undefined,
  level: () => number,
  whole: (self: T) => boolean,
  unheard: (self: T) => void,
) {
  const native = owner && Object.getOwnPropertyDescriptor(owner, "volume");
  if (!native?.get || !native.set) return;
  const { get, set } = native;
  const own = new WeakMap<T, number>();
  const live = living<T>();
  const real = (self: T): number => call(get, self, []);
  /** The first sight of an object is before anything scaled it. */
  const mine = (self: T) => {
    let value = own.get(self);
    if (value === undefined) own.set(self, (value = real(self)));
    return value;
  };
  const target = (self: T) => mine(self) * (whole(self) ? 1 : level());
  const apply = (self: T) => {
    live.add(self);
    const next = target(self);
    if (Math.abs(real(self) - next) > CLOSE) call(set, self, [next]);
  };
  Object.defineProperty(owner, "volume", {
    ...native,
    get: new Proxy(get, {
      apply: (_, self) => own.get(self) ?? call(get, self, []),
    }),
    set: new Proxy(set, {
      apply(_, self, args) {
        const next = Number(args[0]);
        // The engine refuses these with its own error.
        if (!(next >= 0 && next <= 1)) return call(set, self, args);
        const before = mine(self),
          heard = real(self);
        own.set(self, next);
        apply(self);
        if (before !== next && real(self) === heard) unheard(self);
      },
    }),
  });
  return {
    apply,
    all: () => live.each(apply),
    /** The engine's own controls changed the real value: take it over. */
    adopt(self: T) {
      if (!own.has(self)) return apply(self);
      const now = real(self);
      if (Math.abs(now - target(self)) <= CLOSE) return;
      const by = whole(self) ? 1 : level();
      own.set(self, by > 0 ? Math.min(1, now / by) : now);
      apply(self);
    },
  };
}

export function installTabVolume(win: Win, start: number): SetTabVolume {
  const existing = (win as any)[INSTALLED] as SetTabVolume | undefined;
  if (existing) {
    // The same window may get a new document: only listen there again.
    existing();
    return existing;
  }
  let level = start;
  const now = () => level;
  const { WeakMap, Event, HTMLMediaElement, AudioNode } = win;

  // Video and audio elements.
  const routed = new WeakSet<HTMLMediaElement>();
  const media = scaled<HTMLMediaElement>(
    HTMLMediaElement?.prototype,
    now,
    (element) => routed.has(element),
    // Nothing changed for the engine, but it did for the page's own slider.
    (element) =>
      queueMicrotask(() => element.dispatchEvent(new Event("volumechange"))),
  );
  const isMedia = (value: unknown): value is HTMLMediaElement =>
    !!HTMLMediaElement && value instanceof HTMLMediaElement;
  const seen = (value: unknown) => {
    if (isMedia(value)) media?.apply(value);
  };
  const proto = HTMLMediaElement?.prototype;
  for (const name of ["play", "load"])
    method(proto, name, (native, self, args) => {
      seen(self);
      return call(native, self, args);
    });
  for (const name of ["src", "srcObject", "autoplay"]) onSet(proto, name, seen);
  // An element outside the document may start from its attributes alone.
  if (proto)
    for (const name of ["setAttribute", "setAttributeNS"] as const) {
      const native = win.Element.prototype[name];
      Object.defineProperty(proto, name, {
        configurable: true,
        writable: true,
        value: new Proxy(native, {
          apply(target, self, args) {
            call(target, self, args);
            seen(self);
          },
        }),
      });
    }

  // Markup can start a sound without a script: copies and parsed HTML, which
  // may never enter the document.
  // The engine's own, as the page may replace them.
  const queries = [win.Document, win.DocumentFragment, win.Element].map(
    (type) => [type, type.prototype.querySelectorAll] as const,
  );
  const queryAll = (root: any, names: string): Element[] => {
    const own = queries.find(([type]) => root instanceof type)?.[1];
    return own ? [...(call(own, root, [names]) as Iterable<Element>)] : [];
  };
  const within = (root: any) => {
    seen(root);
    if (root?.firstElementChild) queryAll(root, "video, audio").forEach(seen);
  };
  for (const [owner, name] of [
    [win.Node?.prototype, "cloneNode"],
    [win.Document?.prototype, "importNode"],
    [win.Range?.prototype, "createContextualFragment"],
  ] as const)
    method(owner, name, (native, self, args) => {
      const made = call(native as any, self, args);
      within(made);
      return made;
    });
  for (const owner of [win.Element?.prototype, win.ShadowRoot?.prototype])
    onSet(owner, "innerHTML", within);
  method(win.Element?.prototype, "insertAdjacentHTML", (native, self, args) => {
    call(native, self, args);
    within(self);
  });

  // Web Audio.
  const gains = new WeakMap<BaseAudioContext, GainNode>();
  const outputs = living<GainNode>();
  const connect = AudioNode?.prototype.connect as Function | undefined;
  /** The speakers, not a node of an offline rendering. */
  const isOutput = (to: any): to is AudioDestinationNode =>
    !!to?.context &&
    to.context.destination === to &&
    !("startRendering" in to.context);
  const master = (context: BaseAudioContext) => {
    let gain = gains.get(context);
    if (!gain) {
      gain = context.createGain();
      gain.gain.value = level;
      call(connect!, gain, [context.destination]);
      gains.set(context, gain);
      outputs.add(gain);
    }
    return gain;
  };
  method(AudioNode?.prototype, "connect", (native, self, args) => {
    const to = args[0];
    if (!isOutput(to)) return call(native, self, args);
    call(native, self, [master(to.context), ...args.slice(1)]);
    return to;
  });
  method(AudioNode?.prototype, "disconnect", (native, self, args) => {
    const to = args[0];
    const gain = isOutput(to) ? gains.get(to.context) : undefined;
    return call(native, self, gain ? [gain, ...args.slice(1)] : args);
  });
  // An element played through Web Audio is scaled there, once.
  const routeOwn = (element: unknown) => {
    if (!isMedia(element)) return;
    routed.add(element);
    media?.apply(element);
  };
  /** The element may belong to a frame, which scales it. */
  const route = (element: any) => {
    routeOwn(element);
    const home = element?.ownerDocument?.defaultView;
    if (home && home !== win) home[INSTALLED]?.route?.(element);
  };
  method(
    win.AudioContext?.prototype,
    "createMediaElementSource",
    (native, self, args) => {
      const node = call(native as any, self, args);
      route(args[0]);
      return node;
    },
  );
  const Source = win.MediaElementAudioSourceNode;
  if (Source)
    Object.defineProperty(win, "MediaElementAudioSourceNode", {
      configurable: true,
      writable: true,
      enumerable: false,
      value: new Proxy(Source, {
        construct(native, args, target) {
          const node = Reflect.construct(native, args, target);
          route(args[1]?.mediaElement);
          return node;
        },
      }),
    });

  // Speech.
  const speech = scaled<SpeechSynthesisUtterance>(
    win.SpeechSynthesisUtterance?.prototype,
    now,
    () => false,
    () => {},
  );
  method(win.SpeechSynthesis?.prototype, "speak", (native, self, args) => {
    if (args[0] instanceof win.SpeechSynthesisUtterance) speech?.apply(args[0]);
    return call(native, self, args);
  });

  // Frames. One from another site asks its parent and is told of changes.
  const frames = new Set<Window>();
  const tell = (frame: Window) => frame.postMessage({ [MESSAGE]: level }, "*");
  const addFrame = (frame: Window) => {
    for (const old of frames) if (old.closed) frames.delete(old);
    frames.add(frame);
  };
  const inside = (target: any) => {
    try {
      // Another site's frame runs this script itself; WebKit would write an
      // error to the page's console for only asking.
      const from = target.srcdoc ? "" : target.src || target.data;
      if (from && /^https?:/.test(from) && new URL(from).origin !== win.origin)
        return;
      const inner = target?.contentDocument?.defaultView as Win | null;
      if (!inner || inner === win) return;
      if (isSignIn(inner.location.hostname, inner.location.pathname)) return;
      installTabVolume(inner, level)(level);
      addFrame(inner);
    } catch {
      /* The frame went away. */
    }
  };
  const onMessage = (event: MessageEvent) => {
    const data = event.data;
    if (!data || typeof data !== "object" || !(MESSAGE in data)) return;
    event.stopImmediatePropagation();
    const said = data[MESSAGE];
    if (said === "ask" && event.source) {
      addFrame(event.source as Window);
      tell(event.source as Window);
    } else if (win.parent !== win && event.source === win.parent) set(said);
  };

  // Elements in the document, and in each shadow tree.
  const onMedia = (event: Event) => {
    if (!isMedia(event.target)) return;
    if (event.type === "volumechange") media?.adopt(event.target);
    else media?.apply(event.target);
  };
  const onLoad = (event: Event) => {
    if (event.target && "contentDocument" in event.target) inside(event.target);
  };
  const watch = (root: Document | ShadowRoot) => {
    for (const type of ["loadstart", "loadedmetadata", "play", "volumechange"])
      root.addEventListener(type, onMedia, true);
    root.addEventListener("load", onLoad, true);
  };
  method(win.Element?.prototype, "attachShadow", (native, self, args) => {
    const root = call(native as any, self, args) as ShadowRoot;
    watch(root);
    return root;
  });
  const hear = () => {
    win.addEventListener("message", onMessage, true);
    watch(win.document);
  };
  /**
   * Also after document.open(), which removes every listener: what started
   * without them is found in the document.
   */
  const listen = () => {
    hear();
    within(win.document);
    queryAll(win.document, "iframe, frame, object").forEach(inside);
  };
  // The page rewrites itself: its next sound may start before the desktop app
  // says anything.
  for (const name of ["open", "write", "writeln", "close"])
    method(win.Document?.prototype, name, (native, self, args) => {
      const result = call(native as any, self, args);
      if (self === win.document) hear();
      return result;
    });
  /** Shadow trees written in the page's HTML. */
  const shadows = () => {
    for (const element of queryAll(win.document, "*")) {
      const root = element.shadowRoot;
      if (!root) continue;
      watch(root);
      within(root);
    }
  };
  if (win.document.readyState === "loading")
    win.document.addEventListener("DOMContentLoaded", shadows, { once: true });
  else shadows();

  const set: SetTabVolume = (next) => {
    listen();
    if (typeof next !== "number" || !(next >= 0 && next <= 1)) return;
    level = next;
    media?.all();
    speech?.all();
    outputs.each((gain) => {
      gain.gain.value = level;
    });
    for (const frame of frames)
      if (frame.closed) frames.delete(frame);
      else tell(frame);
  };
  set.route = routeOwn;
  Object.defineProperty(win, INSTALLED, { value: set });
  listen();
  return set;
}

/** One document or frame of a tab, at its start. */
export function startTabVolume(win: Win, level: number) {
  if (excluded(win)) return;
  installTabVolume(win, (win as any)[EARLY] ?? level);
  if (win.parent !== win) win.parent.postMessage({ [MESSAGE]: "ask" }, "*");
}
