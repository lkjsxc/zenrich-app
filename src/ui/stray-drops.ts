import { useEffect } from "react";

/**
 * A file dropped where nothing takes it would replace Zenrich with that file.
 * Places that take files (the assistant) handle the event first.
 */
export function useStrayDrops() {
  useEffect(() => {
    const refuse = (e: DragEvent) => {
      if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files"))
        return;
      // A file field takes a drop by itself.
      if (e.target instanceof HTMLInputElement && e.target.type === "file")
        return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", refuse);
    window.addEventListener("drop", refuse);
    return () => {
      window.removeEventListener("dragover", refuse);
      window.removeEventListener("drop", refuse);
    };
  }, []);
}
