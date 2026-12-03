export const POST_PLATFORMS = ["Ed Discussion", "Piazza", "Microsoft Teams", "Other class forum"] as const;
export type PostPlatform = (typeof POST_PLATFORMS)[number];

export const FILE_KINDS = ["auto", "syllabus", "ics", "email", "gradescope", "spreadsheet"] as const;
export const TEXT_KINDS = ["syllabus", "email", "gradescope", "spreadsheet", "class_post"] as const;
export type FileKind = (typeof FILE_KINDS)[number];
export type TextKind = (typeof TEXT_KINDS)[number];
export type ImportKind = FileKind | TextKind;

export function isImportKind(value: string): value is ImportKind {
  return [...FILE_KINDS, ...TEXT_KINDS].some(kind => kind === value);
}
