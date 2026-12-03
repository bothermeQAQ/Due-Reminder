import type { ReactNode } from "react";
import { CourseDot } from "@/components/ui/Misc";
import { cn } from "@/components/ui/cn";

interface TaskLineProps {
  title: ReactNode;
  course?: { code: string; color?: string | null };
  exam?: string;
  due: string;
  dueClass?: string;
  done?: boolean;
  muted?: boolean;
  children?: ReactNode;
}

export function TaskLine({ title, course, exam, due, dueClass, done, muted, children }: TaskLineProps) {
  return (
    <div className="min-w-0 flex-1">
      <div className="task-line">
        <p className={cn("task-title min-w-0 text-body-lg font-medium leading-5", done ? "text-ink-3 line-through" : muted ? "text-ink-3" : "text-ink")}>{title}</p>
        {due && <span className={cn("task-due text-small tnum", done ? "text-ink-3" : dueClass ?? "text-ink-2")}>{due}</span>}
        {(course || exam) && <div className="task-course flex flex-wrap items-center gap-x-2 text-meta text-ink-3">
          {course && <span className="inline-flex items-center gap-1.5"><CourseDot color={course.color} size={7} />{course.code}</span>}
          {exam && <span className="font-medium text-exam">{exam}</span>}
        </div>}
      </div>
      {children}
    </div>
  );
}

export function ChangeLine({ before, after }: { before: string; after: string }) {
  return <span className="inline-flex flex-wrap items-baseline gap-x-1 rounded bg-warn-soft px-1.5 py-0.5 text-meta text-warn"><span>Deadline moved</span><del>{before}</del><span aria-hidden>→</span><span className="sr-only">to</span><strong className="font-medium">{after}</strong></span>;
}
