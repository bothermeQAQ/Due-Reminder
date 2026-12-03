"use client";

import { useState } from "react";
import { Camera, Mail, MessageSquare, Table2 } from "lucide-react";
import { WorldTree } from "@/components/ui/WorldTree";

export function SourceTree() {
  const [shared, setShared] = useState(false);
  const labels = shared ? ["Class post", "Spreadsheet", "Email"] : ["Canvas", "GitHub", "Syllabus scan"];
  return (
    <figure>
      <svg className="source-tree" viewBox="0 0 320 190" role="img" aria-label={`${labels.join(", ")} feed one Due Reminder tree.`}>
        <circle cx="160" cy="49" r="47" fill="var(--course-rose)" opacity=".62" />
        <g transform="translate(120 7) scale(2.5)"><WorldTree /></g>
        <g fill="none" stroke="var(--tree-thread)" strokeWidth="1.6" strokeLinecap="round">
          <path d="M126 82C111 91 92 86 76 98S56 114 56 125" />
          <path d="M155 86C154 101 160 108 160 125" />
          <path d="M190 81C206 91 226 87 243 98S264 114 264 125" />
        </g>
        <g fill="var(--accent-soft)">
          <circle cx="56" cy="139" r="19" /><circle cx="264" cy="139" r="19" />
        </g>
        <circle cx="160" cy="139" r="19" fill="var(--course-rose)" />
        {shared ? <g color="var(--accent-text)" strokeWidth="1.8">
          <MessageSquare x="46" y="129" width="20" height="20" />
          <Table2 x="150" y="129" width="20" height="20" color="var(--warn)" />
          <Mail x="254" y="129" width="20" height="20" />
        </g> : <g>
          <image href="/platforms/canvas.svg" x="46" y="129" width="20" height="20" />
          <image href="/platforms/github.svg" x="150" y="129" width="20" height="20" className="dark:invert" />
          <Camera x="254" y="129" width="20" height="20" color="var(--accent-text)" strokeWidth="1.8" />
        </g>}
        <g className="source-tree-labels" textAnchor="middle" fill="var(--ink-2)" fontSize="12" fontWeight="550">
          {labels.map((label, i) => <text key={label} x={56 + 104 * i} y="177">{label}</text>)}
        </g>
      </svg>
      <div className="source-tree-switch" role="group" aria-label="Explore deadline sources">
        <button type="button" aria-pressed={!shared} onClick={() => setShared(false)}>Course materials</button>
        <button type="button" aria-pressed={shared} onClick={() => setShared(true)}>Shared updates</button>
      </div>
    </figure>
  );
}
