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
  explainTagline: "Explain it to me: teach the AI what you just learned. If you can't explain it, you haven't understood it yet.",
  explainPickTopic: "What will you explain?",
  explainTopicPlaceholder: "Or type any topic…",
  explainStart: "Start",
  explainPlaceholder: (topic) => `Explain ${topic} in your own words…`,
  explainFinish: "Finish",
  explainNewTopic: "New topic",
  explainNoRegion: "Circled regions are not used in Explain mode.",
  openSlide: "Open the slide",
  insertSlide: "Insert on page",
  slideAdded: "Slide added. Circle part of it and ask.",
  noSlides: "No slides yet. Add course files in the course view.",

  // mock exams (Phase 4A)
  exams: "Exams",
  examPreset: "Kind of exam",
  examTopic: "Topic",
  examDifficulty: "Difficulty",
  examMinutes: "Minutes (optional)",
  presets: { full: "Full mock exam", topic: "One topic", quiz: "Quick quiz" },
  difficulties: { easier: "Easier", exam: "Like the exam", harder: "Harder" },
  generateExam: "Generate",
  refreshProfile: "Refresh profile",
  noProfile: "No exam profile yet. It is built when you generate the first exam.",
  profileLine: (basis, p) => (basis === "past_exams" ? "Based on your past exams" : basis === "exercises" ? "Based on your exercises (no past exams found)" : "No past exams found: using a typical exam format") + `: ${p.durationMinutes} min, ${p.totalPoints} points, ${p.questionCount.min}-${p.questionCount.max} exercises`,
  confirmDeleteExam: (t) => `Delete "${t}"?`,
  examGenerating: (d, t) => `Writing and checking questions… (${d}/${t})`,
  examFailed: "No question could be verified. Try again or choose another topic.",
  examSummary: (n, pts, min) => `${n} question${n === 1 ? "" : "s"}, ${pts} points, ${min} min`,
  points: (n) => `${n} pt${n === 1 ? "" : "s"}`,
  showSolutions: "Show solutions",
  hideSolutions: "Hide solutions",
  solution: "Solution",
  finalAnswers: "Final answers",
  markingScheme: "Marking scheme",
  verified: "verified ✓",
  repaired: "repaired and verified ✓",
  droppedNote: (n) => `${n} question${n === 1 ? " was" : "s were"} left out because they could not be verified.`,

  // taking and grading exams (Phase 4B)
  examTutorOff: "The tutor is off during the exam.",
  moreSpace: "More space",
  submitExam: "Submit exam",
  submitAnyway: (n) => `${n} question${n === 1 ? " has" : "s have"} no answer. Submit anyway?`,
  timeLeft: (t) => `Time left: ${t}`,
  timeUp: "Time is up. Submit when you're ready.",
  grading: (d, t) => `Grading… ${d}/${t}`,
  gradingFailed: "Grading failed. Check the API keys and press Retry.",
  scoreBanner: (s, m) => `Score ${s} / ${m}.`,
  seeResults: "See results",
  readAs: "Read as",
  criteria: "Marking criteria",
  takeExam: "Take this exam",
  timedQuestion: "Timed?",
  timed: "Timed",
  untimed: "Not timed",
  byQuestion: "By question",
  byTopic: "By topic",
  weakTopics: "Weak topics",
  practiceTopic: "Practice this topic",
  openExamPage: "Open the exam page",
  attemptScore: (s, m) => `Last attempt: ${s}/${m}`,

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

  // flashcards and train mode (Phase 6)
  cardsTitle: "Review cards",
  dueLine: (due, fresh) => `${due} due · ${fresh} new`,
  toReviewToday: (n) => `${n} to review today`,
  reviewCards: "Review cards",
  trainAudio: "Train (audio)",
  makeCards: "Make cards",
  makeCardsMistakes: "Cards from my mistakes",
  makeCardsMistakesFromAttempt: "Make flashcards from my mistakes",
  cardsQueued: "Making cards… they appear in a minute.",
  cardsNone: "No cards yet. Press Make cards to create them from your course.",
  cardsBrowse: "Browse cards",
  hideCards: "Hide cards",
  suspend: "Suspend",
  unsuspend: "Resume",
  save: "Save",
  confirmDeleteCard: "Delete this card?",
  showAnswer: "Show answer",
  rateAgain: "Again",
  rateHard: "Hard",
  rateGood: "Good",
  rateEasy: "Easy",
  doneToday: "Done for today",
  doneTodayDetail: (n) => `You reviewed ${n} card${n === 1 ? "" : "s"}.`,
  nextDue: (when) => `Next card due ${when}`,
  nothingDue: "Nothing to review right now.",
  backToCourse: "Back to the course",
  trainStart: "Start",
  trainListening: "Listening… answer out loud",
  trainDone: "Done",
  trainSkip: "Skip",
  trainTypePlaceholder: "Type your answer",
  trainSubmit: "Check",
  trainNoSpeech: "Speech is not available in this browser. Type your answers instead.",
  trainGrading: "Checking your answer…",
  trainYouSaid: "You said",
  trainRatingHint: "Tap to change the rating",
  cardLoadFailed: "The cards could not be loaded.",

  // check my work (Phase 7)
  checkWork: "Check my work",
  checkWorkHint: "Circle your solution, then press Check my work.",
  checkWorkDone: (n, e) => `${n} step${n === 1 ? "" : "s"} checked: ${e} to look at again.`,
  checkWorkAllGood: "Every step I could check looks right.",
  checkWorkTooMany: (n) => `That is too many lines to check at once (the limit is ${n}). Circle a smaller part.`,
  checkWorkBusy: "Checking…",

  // usage view and onboarding (Phase 8)
  usage: {
    today: "Today",
    week: "7 days",
    all: "All time",
    none: "No model calls yet.",
    free: "free/unknown",
    featureHead: ["Feature", "Calls", "Cached", "In", "Out", "Cost"],
    modelHead: ["Model", "Calls", "In", "Out", "Cost"],
    summary: (calls, cachedPct, inTok, outTok, cost) => `${calls.toLocaleString("en-US")} calls (${cachedPct}% from the cache), ${inTok.toLocaleString("en-US")} tokens in, ${outTok.toLocaleString("en-US")} out, estimated cost ${cost}`
  },
  onboarding: {
    welcomeTitle: (app) => `Welcome to ${app}`,
    pitch: "Your course, your handwriting, a tutor that knows both.",
    steps: ["Create a course.", "Drop in your slides, exercises and past exams.", "Ask questions on a page, explain topics, take a mock exam, review cards."],
    createFirst: "Create my first course",
    title: "Getting started",
    dismiss: "Hide",
    items: {
      upload: "Upload course material",
      map: "Wait for the course map",
      ask: "Ask the tutor on a page",
      explain: "Try Explain mode",
      quiz: "Take a quick quiz",
      cards: "Review flashcards"
    }
  },

  // key panel, access code and composer buttons (Phase 8 sweep)
  keyPanel: {
    needCode: "Enter the access code to see the key status.",
    offline: "The server is not reachable. Check that npm start is still running.",
    model: (m) => `Model: ${m}`,
    noModel: "No model set in config.js",
    none: "No keys loaded",
    total: (tokens, requests) => `Total since server start: ${tokens} tokens in ${requests} ${requests === "1" ? "request" : "requests"}`,
    noTokens: "No tokens used yet",
    key: (provider, n) => `${provider}, key ${n}`,
    rateLimited: (when) => `rate-limited, ${when}`,
    limitedModel: (m, when) => `${m}: rate-limited, ${when}`,
    unreported: (n) => `${n} ${n === 1 ? "response" : "responses"} did not report token usage`
  },
  access: {
    title: "Access code",
    sub: "This tutor is in a small test. Enter the code you received to continue.",
    placeholder: "Code",
    codeLabel: "Access code",
    submit: "Continue",
    unreachable: "The server is not reachable. Try again in a moment.",
    again: "Enter the access code to continue."
  },
  stopLabel: "Stop",
  sendLabel: "Send",

  // text bound to static HTML through data-s / data-s-attr (see applyStrings)
  ui: {
    canvas: "Writing canvas",
    location: "Location",
    backToCourse: "Back to the course",
    pageTitle: "Page title",
    untitledPage: "Untitled page",
    prevPage: "Previous page",
    nextPage: "Next page",
    addPageLabel: "Add a page after this one",
    addPageTip: "Add page",
    tools: "Tools",
    penTip: "Pen (P)",
    pen: "Pen",
    moveTip: "Move images (M)",
    move: "Move",
    eraserTip: "Eraser (E)",
    eraser: "Eraser",
    lassoTip: "Lasso (S)",
    lasso: "Lasso",
    courseSlides: "Course slides",
    undoTip: "Undo (Ctrl+Z)",
    undo: "Undo",
    clearTip: "Clear page",
    apiKeys: "API keys",
    close: "Close",
    document: "Document",
    apiKeysSub: "Requests use the first available key. Token counts are reported by the provider.",
    removeRegion: "Remove circled region",
    mode: "Mode",
    ask: "Ask",
    explain: "Explain",
    explainTip: "Teach the AI what you just learned",
    finish: "Finish",
    checkWork: "Check my work",
    message: "Message",
    messagePlaceholder: "Ask anything, or write on the page and press send",
    send: "Send",
    circledRegion: "Circled region",
    handwriting: "Handwriting",
    tabKeys: "Keys",
    tabUsage: "Usage",
    reviewTitle: "Review",
  },

  // empty-page hint text is drawn on the canvas by render.js
  composerPlaceholder: "Ask anything, or write on the page and press send"
};

// Looks up "key" or "group.key" in S; undefined when missing.
export function lookupString(key) {
  return String(key).split(".").reduce((o, k) => (o && typeof o === "object" ? o[k] : undefined), S);
}

// Fills static HTML from S: data-s="ui.pen" sets the text; data-s-attr="aria-label:ui.pen;data-tip:ui.penTip" sets attributes.
export function applyStrings(root = document) {
  for (const el of root.querySelectorAll("[data-s]")) {
    const v = lookupString(el.dataset.s);
    if (typeof v === "string") el.textContent = v;
  }
  for (const el of root.querySelectorAll("[data-s-attr]")) {
    for (const pair of el.dataset.sAttr.split(";")) {
      const [attr, key] = pair.split(":").map((x) => x.trim());
      const v = lookupString(key);
      if (attr && typeof v === "string") el.setAttribute(attr, v);
    }
  }
}
