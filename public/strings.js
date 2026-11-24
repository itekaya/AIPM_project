// All UI text lives here so it can be reviewed and translated in one place.
export const S = {
  appName: "Tutor",

  // labels
  course: "Course",
  notebook: "Notebook",
  page: "Page",
  pageN: (n) => `Page ${n}`,
  courses: "Courses",
  newCourse: "New course",
  newNotebook: "+ Notebook",
  newPage: "+ Page",
  rename: "Rename",
  delete: "Delete",
  create: "Create",
  cancel: "Cancel",
  back: "Back",
  menu: "More",
  coursePlaceholder: "Course name, for example Linear algebra",
  notebookPlaceholder: "Notebook name",
  confirmDeleteCourse: (t) => `Delete "${t}" with all its notebooks and pages?`,
  confirmDeleteNotebook: (t) => `Delete notebook "${t}" and its pages?`,
  confirmDeletePage: "Delete this page?",
  prevPage: "Previous page",
  nextPage: "Next page",
  addPage: "Add a page after this one",
  pageTitlePlaceholder: "Untitled page",
  updated: (when) => `Updated ${when}`,
  counts: (nb, pg) => `${nb} notebook${nb === 1 ? "" : "s"}, ${pg} page${pg === 1 ? "" : "s"}`,

  // course materials (Phase 2A)
  materials: "Materials",
  dropFiles: "Drop slides, exercise sheets, solutions, past exams or notes here",
  chooseFiles: "Choose files",
  noMaterials: "No files yet. Add your course files and the app will read them page by page.",
  docType: "Document type",
  docTypes: {
    slides: "Slides",
    exercises: "Exercises",
    solutions: "Solutions",
    exercises_with_solutions: "Exercises + solutions",
    past_exam: "Past exam",
    past_exam_solutions: "Past exam solutions",
    notes: "Notes",
    other: "Other"
  },
  retry: "Retry",
  confirmDeleteDoc: (t) => `Delete "${t}" and everything read from it?`,
  docReady: (n) => `Ready, ${n} page${n === 1 ? "" : "s"}`,
  docFailed: (why) => (why ? `Failed: ${why}` : "Failed"),
  stagePrepare: "Preparing…",
  stageRender: (d, t) => `Rendering pages ${d}/${t}`,
  stageClassify: "Detecting type…",
  stageExtract: (d, t) => `Reading pages ${d}/${t}`,

  // course map and search (Phase 2B)
  courseMap: "Course map",
  rebuildMap: "Rebuild",
  mapNotBuilt: "The course map appears after your files have been read.",
  mapBuilding: (stage, d, t) => `Building the course map (${{ lectures: "lecture notes", exercises: "exercises", map: "topics", chunks: "search index", embed: "embeddings" }[stage] || stage || "starting"}, ${d}/${t})…`,
  topicWeight: "How much this topic weighs in exams and exercises",
  prerequisites: "Builds on",
  lecture: "Lecture notes",
  glossary: (n) => `Glossary (${n})`,
  formulas: (n) => `Formulas (${n})`,
  search: "Search",
  searchPlaceholder: "Search the course, for example: Bayes theorem",
  noResults: "Nothing found.",
  levels: { slide: "Slide", lecture: "Lecture", exercise: "Exercise" },

  // course slides and modes (Phase 3)
  modes: { ask: "Ask", explain: "Explain" },
  explainComingSoon: "Explain mode is coming soon.",
  openSlide: "Open the slide",
  insertSlide: "Insert on page",
  slideAdded: "Slide added. Circle part of it and ask.",
  noSlides: "No slides yet. Add course files in the course view.",

  // empty states
  noCourses: "No courses yet. Create one to start.",

  // save status
  saved: "Saved",
  saving: "Saving…",
  notSaved: "Not saved, retrying…",
  pageChangedElsewhere: "This page was changed in another tab. It was reloaded.",

  // toasts
  stopped: "Stopped.",
  stoppedBack: "Stopped. Your message is back in the box.",
  regionCircled: "Region circled. Ask about it below, or just press send.",
  clipboardNoImage: "The clipboard does not contain an image. Copy an image, then paste with Ctrl+V.",
  imagePasted: "Image pasted. Pick the Move tool to drag it, or drag its corner to resize it.",
  imageUnreadable: "The pasted image could not be read. Copy it again and paste with Ctrl+V.",
  imageUploadFailed: "The image could not be saved on the server, so it was removed. Paste it again.",
  nothingToUndo: "Nothing to undo.",
  drawClosedLoop: "Draw a closed loop around the passage to select it.",
  nothingToSend: "Type a message, write on the page, or circle something first.",
  enterAccessCode: "Enter the access code, then send again.",
  serverHttp: (status) => `The server returned HTTP ${status}. Send again to retry.`,
  serverUnreachable: "The server is not reachable. Check that npm start is still running, then send again.",
  pageCleared: "Page cleared. Undo restores it.",
  pageLoadFailed: "This page could not be opened. Go back to the course and try again.",
  courseLoadFailed: "This course could not be opened.",
  notFoundCourse: "This course no longer exists.",

  // empty-page hint text is drawn on the canvas by render.js
  composerPlaceholder: "Ask anything, or write on the page and press send"
};
