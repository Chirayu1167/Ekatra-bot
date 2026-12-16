import { LIMITS, MEDIA_KINDS, lessonCreateSchema, type LessonCreateInput, type LessonItem } from '../types/course';
import { columnIndex, parseCsv } from './csv';

/**
 * Course CSV import (ported from MicroLearn). One CSV row is one lesson:
 *
 *   day, day_title, lesson_title, lesson_text, media_url, media_type,
 *   quiz_question, option_a..option_d, correct, explanation
 *
 * Ekatra has no "day" level, so the day is folded into the lesson title ("Day 2 · Title"); the
 * `day_title` column is accepted so a MicroLearn sheet imports unchanged, but it is not stored.
 * Every row is validated with the same schema the admin API uses; the import is all-or-nothing:
 * any bad row rejects the file and nothing is written, so a half-imported course never exists.
 */
export const COURSE_IMPORT_MAX_ROWS = LIMITS.lessonsPerCourseMax;
export const COURSE_IMPORT_MAX_BYTES = 200 * 1024;

export const COURSE_CSV_TEMPLATE = [
  'day,day_title,lesson_title,lesson_text,media_url,media_type,quiz_question,option_a,option_b,option_c,option_d,correct,explanation',
  '1,Welcome,Why short messages work,"People read WhatsApp on the move, so one idea per message works best.",,,What works best on WhatsApp?,One idea per message,A long essay,Five topics at once,,a,Short messages with a single idea are the easiest to read and remember.',
  '1,Welcome,Show it with a picture,"Keep each lesson under about 700 characters. To add media, put its https link in media_url and set media_type to image, video, document, audio or link.",,,,,,,,,',
  '2,Practice,Check your understanding,"Quick questions help learners remember. Give each question 2 to 4 options and explain the right answer.",,,Why add an explanation?,It helps learners understand the answer,It makes messages longer,It is required by WhatsApp,,a,A short explanation turns a quiz into a lesson.',
  '',
].join('\r\n');

export interface CourseImportError {
  line: number;
  message: string;
}

export interface CourseImportResult {
  /** Set when the whole file cannot be used (empty, missing columns, too large). */
  fatal: string | null;
  lessons: LessonCreateInput[];
  errors: CourseImportError[];
}

const MEDIA_TYPES = new Set<string>([...MEDIA_KINDS, 'link']);
const OPTION_COLUMNS = ['option_a', 'option_b', 'option_c', 'option_d'] as const;

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

export function parseCourseCsv(text: string): CourseImportResult {
  const fail = (fatal: string): CourseImportResult => ({ fatal, lessons: [], errors: [] });
  if (Buffer.byteLength(text, 'utf8') > COURSE_IMPORT_MAX_BYTES) {
    return fail(`The file is larger than ${COURSE_IMPORT_MAX_BYTES / 1024} KB.`);
  }
  const rows = parseCsv(text).filter((r) => r.some((c) => c.trim() !== ''));
  const header = rows[0];
  if (!header) return fail('The file is empty.');

  const col = {
    day: columnIndex(header, ['day']),
    title: columnIndex(header, ['lesson_title', 'title']),
    text: columnIndex(header, ['lesson_text', 'text', 'content']),
    mediaUrl: columnIndex(header, ['media_url', 'url']),
    mediaType: columnIndex(header, ['media_type', 'type']),
    question: columnIndex(header, ['quiz_question', 'question']),
    options: OPTION_COLUMNS.map((name) => columnIndex(header, [name])),
    correct: columnIndex(header, ['correct', 'correct_answer']),
    explanation: columnIndex(header, ['explanation']),
  };
  if (col.title < 0) return fail('The file needs a "lesson_title" column.');
  if (col.text < 0) return fail('The file needs a "lesson_text" column.');
  const body = rows.slice(1);
  if (body.length === 0) return fail('The file has a header but no lessons.');
  if (body.length > COURSE_IMPORT_MAX_ROWS) {
    return fail(`A course can have at most ${COURSE_IMPORT_MAX_ROWS} lessons; the file has ${body.length}.`);
  }

  const cell = (row: string[], index: number) => (index < 0 ? '' : (row[index] ?? '').trim());
  const lessons: LessonCreateInput[] = [];
  const errors: CourseImportError[] = [];

  body.forEach((row, i) => {
    const line = i + 2;
    const problems: string[] = [];
    const title = cell(row, col.title);
    const day = cell(row, col.day);
    if (!title) problems.push('lesson_title is missing');
    if (day && !/^\d{1,3}$/.test(day)) problems.push('day must be a number');

    const items: LessonItem[] = [];
    const lessonText = cell(row, col.text);
    if (lessonText) items.push({ kind: 'text', text: lessonText });

    const mediaUrl = cell(row, col.mediaUrl);
    const mediaType = cell(row, col.mediaType).toLowerCase();
    if (mediaUrl || mediaType) {
      if (!mediaUrl) problems.push('media_type is set but media_url is empty');
      else if (!mediaType) problems.push('media_url needs a media_type (image, video, document, audio or link)');
      else if (!MEDIA_TYPES.has(mediaType)) {
        problems.push(`media_type "${mediaType}" is not one of image, video, document, audio, link`);
      } else if (mediaType === 'link') items.push({ kind: 'link', url: mediaUrl });
      else items.push({ kind: mediaType as 'image', url: mediaUrl });
    }

    const question = cell(row, col.question);
    const options = col.options.map((index) => cell(row, index)).filter(Boolean);
    if (question || options.length > 0) {
      if (!question) problems.push('options are given without a quiz_question');
      else if (options.length < 2) problems.push('a quiz needs at least 2 options');
      else {
        const correctRaw = cell(row, col.correct);
        let correctIndex = -1;
        if (/^[a-d]$/i.test(correctRaw)) {
          const letter = correctRaw.toLowerCase().charCodeAt(0) - 97;
          // Letters refer to the option_a..option_d columns, so map through non-empty options.
          const wanted = col.options[letter] ?? -1;
          const label = cell(row, wanted);
          correctIndex = label ? options.indexOf(label) : -1;
        } else if (correctRaw) {
          correctIndex = options.findIndex((o) => o.toLowerCase() === correctRaw.toLowerCase());
        }
        if (!correctRaw) problems.push('correct is missing (a, b, c, d or the option text)');
        else if (correctIndex < 0) problems.push(`correct "${correctRaw}" does not match an option`);
        const explanation = cell(row, col.explanation);
        items.push({
          kind: 'quiz',
          caption: question,
          ...(explanation && { explanation }),
          options: options.map((label, n) => ({ label, ...(n === correctIndex && { correct: true }) })),
        });
      }
    }

    if (items.length === 0 && problems.length === 0) problems.push('the lesson has no text, media or quiz');

    const fullTitle = truncate(day ? `Day ${Number(day)} · ${title}` : title, LIMITS.lessonTitleMax);
    if (problems.length === 0) {
      const parsed = lessonCreateSchema.safeParse({ title: fullTitle, items });
      if (parsed.success) lessons.push(parsed.data);
      else {
        for (const issue of parsed.error.issues) {
          problems.push(issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message);
        }
      }
    }
    for (const message of problems) errors.push({ line, message });
  });

  return { fatal: null, lessons: errors.length === 0 ? lessons : [], errors };
}
