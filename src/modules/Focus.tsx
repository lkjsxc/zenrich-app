import { useEffect, useState } from "react";
import { Play, Pause, RotateCcw, Leaf } from "lucide-react";
import { useApp } from "../ui/context";
import { PageTitle } from "../ui/shared";
export function Focus() {
  const { notify } = useApp(),
    [duration, setDuration] = useState(25),
    [remaining, setRemaining] = useState(25 * 60),
    [end, setEnd] = useState<number | null>(null);
  useEffect(() => {
    if (!end) return;
    const tick = () => {
      const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      setRemaining(left);
      if (!left) {
        setEnd(null);
        notify(
          "Your focus session is complete. Take a breath and a short break.",
        );
      }
    };
    tick();
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
  }, [end]);
  return (
    <>
      <PageTitle
        title="Focus timer"
        description="Set a timer for focused study."
      />
      <section className="focus-panel panel">
        <Leaf className="focus-leaf" size={35} />
        <label className="focus-intention">
          <span>Session goal (optional)</span>
          <input
            placeholder="What will you work on?"
            maxLength={200}
          />
        </label>
        <div
          className="focus-clock"
          aria-label={`${Math.floor(remaining / 60)} minutes and ${remaining % 60} seconds remaining`}
        >
          {String(Math.floor(remaining / 60)).padStart(2, "0")}
          <span>:</span>
          {String(remaining % 60).padStart(2, "0")}
        </div>
        <div className="segmented focus-durations">
          {[15, 25, 45].map((n) => (
            <button
              key={n}
              disabled={!!end}
              className={duration === n ? "selected" : ""}
              onClick={() => {
                setDuration(n);
                setRemaining(n * 60);
              }}
            >
              {n} minutes
            </button>
          ))}
        </div>
        <div className="focus-actions">
          <button
            className="button primary"
            onClick={() =>
              end
                ? setEnd(null)
                : remaining > 0
                  ? setEnd(Date.now() + remaining * 1000)
                  : (setRemaining(duration * 60),
                    setEnd(Date.now() + duration * 60000))
            }
          >
            {end ? (
              <>
                <Pause size={17} />
                Pause session
              </>
            ) : (
              <>
                <Play size={17} />
                Start focusing
              </>
            )}
          </button>
          <button
            className="button secondary"
            aria-label="Reset timer"
            onClick={() => {
              setEnd(null);
              setRemaining(duration * 60);
            }}
          >
            <RotateCcw size={17} />
          </button>
        </div>
        <p className="footnote">
          Keep this view open. The timer uses elapsed time, including when the
          tab is in the background. It does not record university attendance.
        </p>
      </section>
    </>
  );
}
