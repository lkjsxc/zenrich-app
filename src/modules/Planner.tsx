import { useState } from "react";
import {
  Plus,
  Check,
  Trash2,
  CalendarDays,
  Download,
  Pencil,
  Archive,
} from "lucide-react";
import { useApp } from "../ui/context";
import {
  PageTitle,
  Empty,
  Dialog,
  Field,
  IconButton,
  useDialogAction,
} from "../ui/shared";
import { db } from "../core/db";
import { taskSchema, type Task } from "../core/schema";
import {
  pendingTasks,
  dayLabel,
  taskToday,
  calendarFile,
} from "../core/domain";
import { download } from "../core/portable";
import { StudySyncStatus } from "./StudySyncStatus";
export function TaskEditor({
  task,
  onClose,
}: {
  task?: Task;
  onClose: () => void;
}) {
  const { run, error } = useDialogAction();
  return (
    <Dialog
      title={task ? "Edit task" : "Add task"}
      onClose={onClose}
      error={error}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          if (
            await run(
              () =>
                db.tasks.put(
                  taskSchema.parse({
                    ...task,
                    id: task?.id ?? crypto.randomUUID(),
                    title: String(f.get("title")).trim(),
                    course: String(f.get("course")).trim(),
                    due: String(f.get("due")),
                    done: task?.done ?? false,
                    createdAt: task?.createdAt ?? Date.now(),
                  }),
                ),
              "Task saved.",
            )
          )
            onClose();
        }}
      >
        <Field label="What’s your next step?">
          <input
            name="title"
            required
            maxLength={300}
            defaultValue={task?.title}
            placeholder="Read chapter two and collect three questions"
            autoFocus
          />
        </Field>
        <div className="form-row">
          <Field label="Course or area">
            <input
              name="course"
              maxLength={200}
              defaultValue={task?.course}
              placeholder="e.g. Cultural anthropology"
            />
          </Field>
          <Field label="Due date">
            <input name="due" type="date" defaultValue={task?.due} />
          </Field>
        </div>
        <div className="dialog-actions">
          <button type="button" className="button secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary">Save task</button>
        </div>
      </form>
    </Dialog>
  );
}
export function TaskRow({
  task,
  edit,
}: {
  task: Task;
  edit?: (t: Task) => void;
}) {
  const { run } = useApp();
  const today = taskToday(task);
  return (
    <div className={"task-row " + (task.done ? "completed" : "")}>
      <button
        className="task-check"
        aria-label={
          task.done ? `Reopen ${task.title}` : `Complete ${task.title}`
        }
        onClick={() =>
          run(() => db.tasks.update(task.id, { done: !task.done }))
        }
      >
        {task.done && <Check size={15} />}
      </button>
      <div className="task-content">
        <strong>{task.title}</strong>
        <span>{task.course || "Personal"}</span>
      </div>
      <span
        className={
          "due " +
          (!task.done && task.due && task.due < today
            ? "overdue"
            : !task.done && task.due === today
              ? "today"
              : "")
        }
      >
        {dayLabel(task.due, today)}
      </span>
      {edit && (
        <>
          <IconButton label={`Edit ${task.title}`} onClick={() => edit(task)}>
            <Pencil size={15} />
          </IconButton>
          <IconButton
            label={`Archive ${task.title}`}
            onClick={() =>
              void run(
                () => db.tasks.update(task.id, { archivedAt: Date.now() }),
                "Task archived.",
              )
            }
          >
            <Archive size={15} />
          </IconButton>
          <IconButton
            label={`Delete ${task.title}`}
            onClick={() => {
              if (confirm("Delete this task?"))
                void run(() => db.tasks.delete(task.id), "Task deleted.");
            }}
          >
            <Trash2 size={15} />
          </IconButton>
        </>
      )}
    </div>
  );
}
export function Planner() {
  const { tasks, run } = useApp(),
    [editing, setEditing] = useState<Task | true | null>(null),
    [filter, setFilter] = useState("open");
  const list =
    filter === "done"
      ? tasks.filter((t) => t.done)
      : pendingTasks(tasks).filter(
          (t) => filter !== "today" || (t.due && t.due <= taskToday(t)),
        );
  return (
    <>
      <PageTitle
        title="Planner"
        description="Keep university deadlines and your own intentions in one place."
        action={
          <button className="button primary" onClick={() => setEditing(true)}>
            <Plus size={17} />
            Add task
          </button>
        }
      />
      <StudySyncStatus />
      <div className="section-toolbar">
        <div className="segmented">
          {["open", "today", "done"].map((f) => (
            <button
              key={f}
              className={filter === f ? "selected" : ""}
              onClick={() => setFilter(f)}
            >
              {f === "open"
                ? "Upcoming"
                : f === "today"
                  ? "Today & overdue"
                  : "Completed"}
            </button>
          ))}
        </div>
        <button
          className="button quiet"
          onClick={() =>
            run(() =>
              download(
                "zenrich-calendar.ics",
                calendarFile(tasks),
                "text/calendar",
              ),
            )
          }
        >
          <Download size={16} />
          Export calendar
        </button>
      </div>
      <section className="panel task-list">
        {list.length ? (
          list.map((t) => <TaskRow task={t} key={t.id} edit={setEditing} />)
        ) : (
          <Empty
            icon={CalendarDays}
            title={
              filter === "done"
                ? "Small steps add up."
                : "Room for your next step."
            }
            action={
              filter !== "done" && (
                <button
                  className="button secondary"
                  onClick={() => setEditing(true)}
                >
                  Add a task
                </button>
              )
            }
          >
            {filter === "done"
              ? "Your completed tasks will appear here."
              : "Add a deadline, a reading session, or something you want to explore."}
          </Empty>
        )}
      </section>
      <p className="footnote">
        Calendar exports contain open tasks with due dates. Import the .ics file
        into your calendar; it is a snapshot, not a live subscription.
      </p>
      {editing && (
        <TaskEditor
          task={editing === true ? undefined : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}
