#!/usr/bin/env node
// Mana cockpit server — chat with mentor (left pane) + ops surface (right pane).
// Ops surface = north stars, long-term goals (+key results), this week's commitments.
//
// Endpoints:
//   GET  /                         → Lit cockpit shell (public/dist/index.html)
//   GET  /dist/assets/*            → Vite-built JS/CSS
//   GET  /api/threads              → list recent threads
//   POST /api/threads              → create thread, return {id, claudeSessionId}
//   GET  /api/threads/:id/messages → messages for a thread
//   POST /api/chat                 → {threadId, message} → SSE stream of mentor reply
//
// Existing observation/decision/loop endpoints from the v2 cockpit kept so
// nothing that was wired to them breaks.

// First on purpose: in dev mode (MANA_ENV=dev) it installs the network and
// command guards before any other module captures fetch or child_process.
import { DEV, devSkip, devBanner } from "./lib/dev-mode";
import http from "node:http";
import { promises as fs, createReadStream } from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { brotliCompressSync, gzipSync, constants as zlibConstants } from "node:zlib";
import {
  db, createThread, readThread, listThreads, searchThreads, setThreadPinned, deleteThread, renameThread, retitleThread, getMessages, messagePage, addMessage, patchMessageContent, logAudit, mentorMessageCount,
  bumpThread,
  createGoal, activeGoals, archivedGoals, patchGoal, restoreGoalFields, goalEvents, destroyGoal,
  createKeyResult, keyResults, setKeyResultDone, deleteKeyResult, renameKeyResult, setKeyResultTargetDate, setKeyResultSource, moveKeyResult, reorderKeyResult,
  createWeeklyCommitment, weeklyCommitments, doneByWeek, setCommitmentDone, deleteCommitment, deleteCommitmentAndFuture, patchCommitment, setCommitmentHidden, carryCommitment, carryOverUndone, carryableUndone, reorderCommitment, getCommitment, setCommitmentRecurring, changeTaskProgress, spawnRecurring,
  allSettings, setSetting, getSetting, setToolPlacement,
  northStars, createNorthStar, renameNorthStar, archiveNorthStar, setNorthStarSymbol, setNorthStarColor, northStarSummary, goalSummary,
  isoWeek, syncPublisherProgress, onPublishedPostsChanged,
  listNotifications, countUnreadNotifications, markNotificationRead, markAllNotificationsRead, dismissNotification, dismissAllNotifications,
  listIdeas, createIdea, setIdeaHidden, renameIdea, deleteIdea, reorderIdea,
  listLearnSkills, getLearnSkill, activeLearnSkill, createLearnSkill, patchLearnSkill, finishLearnSkill, deleteLearnSkill,
  listLearnLessons, getLearnLesson, createLearnLesson, setLearnLessonStatus, patchLearnLesson, deleteLearnLesson,
  submitLearnProof, passLearnLesson, missLearnLesson, addLearnJournal, listLearnJournal,
  listPublisherVerticals, getPublisherVertical, createPublisherVertical, patchPublisherVertical, deletePublisherVertical, orderPublisherVerticals,
  listPublisherDrafts, createPublisherDraft, getPublisherDraft, patchPublisherDraft, deletePublisherDraft, hookOf,
  members,
  notify,
  currentUser,
  runAsUser,
  userMessageContent
} from "./lib/db";
import { GeoNamesPlaces } from "./lib/been-to-places";
const beenToPlaces = new GeoNamesPlaces();
import { BeenToStore, BeenToError } from "./lib/been-to";
import { QuranText, QuranStore, QuranError, surahNumber } from "./lib/quran";
import { QuranQcf } from "./lib/quran-qcf";
import { BookShelf, BooksStore, BooksError } from "./lib/books";
import { LapShelf } from "./lib/lapbook";
import { PlannerHistory } from "./lib/planner-history";
import { whisperAudioCtx } from "./lib/whisper-window";
const plannerHistory = new PlannerHistory(db);
const beenTo = new BeenToStore(db);

import { buildSystemPrompt, streamMentor, PERSONA_DOCS, alwaysLoadedRels, runPersistentTurn, prewarmPersistentTurn } from "./lib/mentor";
import { catchUp, dispatch, dispatchCompanion, fromRunClaudeJson, manaAgentDocs, manaEmbedder, manaMessageSource, manaNotes, openManaCharacter, openManaCompanion, streamCompanionTurn } from "./lib/character";
import { embedPassage, embedQuery, warmEmbeddings } from "./lib/memory-index";
import { aiModes, OPENAI_API_ORIGIN, runClaudeJson } from "./lib/ai";
import { getPractice, listPractice, PracticeError, reviewPractice, startPractice } from "./lib/learn-practice";
import { fallbackTitle, isSmallTalk, suggestTitle } from "./lib/chat-title";
import { fileUnassignedCommitment } from "./lib/goal-filer";
import { tidyText } from "./lib/tidy-text";
import { heldSourceText } from "./lib/memory-held";
import { recentFacts, memoryContext, remember, indexVault, sentinelStatus, captureTurn, retryCaptures, forgetMemory, inspectMemory, reviseMemory, rebuildMemoryIndex, reindexMemoryFiles, startMemoryMaintenance } from "./lib/memory-service";
import { consolidateMemory, consolidationStatus, revertConsolidation } from "./lib/memory-consolidate";
import type { MemoryDomain } from "./lib/sentinel-policy";
import { runProducers, NOTIFICATION_GROUPS, actOnNotification, notifyConsolidation, retireNotifications } from "./lib/notifications";
import { parseNotificationAction, presentNotification } from "./lib/notification-kinds";
import { jobHealth, jobRecord, parseJobRun, recordJobRun, startJobWatch } from "./lib/jobs";
import { backupHealth, parseBackups, readBackups } from "./lib/backups";
import { usageSummary, UsageError, recordUsageEvents, deviceOf } from "./lib/usage";
import { scheduleShelfLifeEstimate } from "./lib/shelf-life";
import { scheduleGroceryEmojiFill } from "./lib/grocery-emoji-fill";
import { scheduleLearnPathFill, scheduleLearnJudge, scheduleLearnScroll } from "./lib/learn-path-fill";
import { scheduleYouTubeScript, generateDraftImagePrompt, isPublisherGenerating } from "./lib/publisher-fill";
import {
  listProofs, proofStats, createProof, patchProof, deleteProof, PROOF_KINDS, type ProofKind, type ProofInput,
  listSamples, getSample, sampleCount, addSample, patchSample, deleteSample, importLinkedInShares, detachLibraryFromVertical,
} from "./lib/publisher-library";
import { scheduleProofFinder, isFindingProof, lastProofFind, proofFindDue } from "./lib/publisher-proof-finder";
import { scheduleGroundedDraft, isWriting, draftError } from "./lib/publisher-writer";
import { fixDraft, fixingIds } from "./lib/publisher-fixer";
import { runPublisherEval, isEvaluating, lastEval } from "./lib/publisher-eval";
import { searchPexels, downloadPexels, pexelsId, type PexelsCredit } from "./lib/pexels";
import { prepareStoredImage, prepareLargeImage, LARGE_IMAGE_SIDE, MAX_IMAGE_BYTES } from "./lib/image-storage";
import { backgroundChanges, saveBackground, isBackgroundSetting, BackgroundError } from "./lib/tools-background";
import { generateImage, fitForLinkedIn, imageJobs, isImagePreset, imageErrorText } from "./lib/publisher-images";
import { fixArticle, titleOf } from "./lib/article-fixer";
import { loadPlaybook, sectionsOf, ARTICLE_PLAYBOOK_FILE } from "./lib/publisher-playbook";
import { voiceFor } from "./lib/publisher-voice";
import { linkedInStatus, saveLinkedInApp, disconnectLinkedIn, authorizeUrl, completeConnect } from "./lib/publisher-linkedin";
import { publishDraft, startPublisherScheduler, blockersForDraft } from "./lib/publisher-publish";
import { parseClaimCheck, textHash } from "./lib/publisher-lint";
import { publisherInsights } from "./lib/publisher-insights";
import { syncDraftMetrics, syncAllPublisherMetrics, startPublisherMetricsTick, hasLinkedInToken, parsePostUrn } from "./lib/publisher-analytics";
import { listTools, listToolsEffective, getTool } from "./lib/tools";
import { syncLinkedInPosts } from "./lib/publisher-linkedin-sync";
import { listProjects, projectDetail, watchProjectNotes } from "./lib/projects";
import { openLiveStream, publishLive, liveScopeForPath, parseAgentEvent, parseOpenEvent, parseUiRequest, requestUi, answerUi } from "./lib/live";
import {
  getGroceryItem, restoreGroceryItem, listGrocery, groceryLastEditedAt, createGroceryItem, setGroceryStatus, patchGroceryItem, deleteGroceryItem, reorderGrocery, backfillGroceryEmojis,
} from "./lib/db";
import {
  listOfficeApps, getOfficeAppIcon, createOfficeApp, patchOfficeApp, deleteOfficeApp, isOfficeStatus,
  sendAgentMessage, listAgentMessages, getAgentMessage, markAgentMessageRead, isHandoffKind,
} from "./lib/db";
import {
  getBaseCurrency, setBaseCurrency, getFinanceSetting, setFinanceSetting,
  listFinanceCategories, findFinanceCategoryByName, createFinanceCategory, patchFinanceCategory, deleteFinanceCategory,
  listFinanceAccounts, findFinanceAccountByName, createFinanceAccount,
  listFinanceTransactions, createFinanceTransaction, deleteFinanceTransaction, patchFinanceTransaction,
  listFinanceBudgets, setFinanceBudget, copyBudgetForward,
  listNetworthSnapshots, setNetworthBalance,
  listFinanceRecurring, createFinanceRecurring, deleteFinanceRecurring, patchFinanceRecurring,
} from "./lib/db";
import { ensureRates, toBaseCached, SUPPORTED_CURRENCIES, type FxNeed } from "./lib/fx";
import { fireRecurringDue, committedForMonth, occurrencesForMonth } from "./lib/finance-recurring";
import {
  listCircles, createCircle, renameCircle, reorderCircles, deleteCircle, resolveCircleId,
  listPeople, getPerson, getPersonDetail, createPerson, patchPerson, deletePerson,
  addPersonToCircle, removePersonFromCircle,
  addFact, updateFact, deleteFact,
  addNote, updateNote, deleteNote,
  addAction, setActionDone, updateActionBody, deleteAction, peopleWithOpenActions,
  listPending, countPending, rejectPending, confirmPending,
  setCircleFocus, setCircleLastImage, getCircleLastImage,
} from "./lib/circle";
import type { FinanceTxType, FinanceTransactionRow, FinanceAccountRow, FinanceRecurringRow } from "./types";
import { mintRealtimeSession } from "./lib/realtime-token";
import { calendarWeek, createEvent, updateEvent, cancelEvent, answerInvite, parseAccount, parseGuests, upcomingMeetings } from "./lib/calendar";
import { initExtensions, routeExtensions, routePublicExtensions, startExtensions, extensionDevSkips, noteSaved } from "./lib/extensions";
import { claudeLoginStatus, startClaudeLogin, finishClaudeLogin } from "./lib/claude-login";
import { pushLinkedInSoon, startLinkedInSiteSync } from "./lib/publisher-site";
import { blogConfig, blogOrigins, noteBlog, isAboutNote, moveNoteBlog, setNoteTags, setNoteFeaturedImage, publishNote, unpublishNote, deleteBlogArticle, syncBlog, pullBlogArticle, blogTags, renameBlogTag, blogSyncTime } from "./lib/notes-blog";
import { commitFile, fileHistory, fileAt } from "./lib/git-history";
import { companionEffortArg, companionModelId, DEFAULT_MENTOR_MODEL, normalizeModelId, providerOf, runnableChatModel } from "./lib/models";
import { parseOpsMarker, opsParseError, type ParsedOps } from "./lib/ops-marker";
import { AccessVerifier, accessConfigFromEnv, accessToken } from "./lib/cf-access";
import { cloudflareMcp, MCP_PATH } from "./lib/cf-mcp";
import { MemberError, type MemberRow } from "./lib/members";
import { isFromThisMachine, dropForgedTailscaleHeaders, normalizeAddress } from "./lib/local-origin";
import { OWNER } from "./lib/owner";
import { setWeekZone } from "./lib/publisher-week";
import { APP_DATA, LEGACY_APP_DATA, appDataPath, isCodePath, isReadOnlyCode, manaPaths } from "./lib/paths";
import { moveAppData } from "./lib/app-data";
import { createTokenGate, TOKEN_HEADER, tokenMatches } from "./lib/cockpit-token";
import { manaRequest, routeWhatsapp, watcherHome, watcherPort } from "./lib/whatsapp";
import { routeWhatsappDashboard } from "./lib/whatsapp-dashboard";
import { fromWatcher, noteFiles, renameActionNote, routeWhatsappActions } from "./lib/whatsapp-actions";
import { createAssistant } from "./lib/whatsapp-assistant";
import { beginTurn, CARRY_EXCHANGES, endTurn, forgetSession, mainThread, renewSession, withoutPrivate, withPassages, type Turn } from "./lib/mana-conversation";
import type { IsoWeek, GoalStatus, MentorEvent, ToolCalls, Attachment, PersonaKey, OfficeAppRow } from "./types";

// Matches `[[ops: ...]]` markers the mentor writes inline. The body is parsed
// for a verb + args. Verbs: load-week, add-commitment, add-goal, add-kr,
// set-goal, done, remove, rename-goal, rename-kr, rename-commitment.
// See 60_Agent-System/goals-advisor.md for the full spec.
// A single "]" inside the body is fine (post text can hold one); "]]" ends it.
const OPS_MARKER = /\[\[ops:\s*((?:[^\]]|\](?!\]))+?)\s*\]\]/gi;

// Local result type for ops dispatch. The original JS emits these shapes
// verbatim to the SSE stream — kept exactly to preserve the client contract.
// (Shared `OpsAction` in ./types uses `message` for errors; the runtime wire
// shape from server.js used `error`, so we keep the runtime-faithful type here.)
type OpsResult =
  | { action: "load-week"; week: string }
  | { action: "refresh"; week?: string; noteId?: number | bigint; added?: { kind: "idea" | "goal" | "kr" | "commitment"; id: number }; removed?: Array<{ kind: "commitment"; id: number; title: string }> }
  | { action: "open-person"; person: number }
  | { action: "error"; error: string };

// Run one marker body: parse it, then execute it. A body that doesn't parse
// comes back as an error the chat shows, so a dropped edit is never silent.
async function runOpsMarker(body: string, role: ManaUser["role"]): Promise<OpsResult | null> {
  const parsed = parseOpsMarker(body);
  if (!parsed) {
    console.warn(`[ops] unparseable marker: ${JSON.stringify(body.slice(0, 200))}`);
    return { action: "error", error: opsParseError(body) };
  }
  if (parsed.verb.startsWith("cal-") && role !== "owner") {
    return { action: "error", error: "Only the owner can change this calendar." };
  }
  return executeOps(parsed);
}

// Execute an ops marker. Returns an SSE event payload to forward to the client,
// or null on no-op / error.
async function executeOps(parsed: ParsedOps | null): Promise<OpsResult | null> {
  if (!parsed) return null;
  const { verb, args } = parsed;
  console.log(`[ops] verb=${verb} args=${JSON.stringify(args)}`);
  try {
    // ── His calendar (lib/calendar.ts). Failures come back as errors the chat shows. ──
    if (verb === "cal-block" || verb === "cal-invite") {
      const guests = verb === "cal-invite" ? parseGuests(args.guests) : [];
      if (verb === "cal-invite" && !guests.length) return { action: "error", error: "cal-invite needs guests=email,email" };
      const e = await createEvent({ account: parseAccount(args.account || (verb === "cal-block" ? "personal" : "work")), title: args.text || args.title || "", start: args.start || "", end: args.end || "", guests, meet: args.meet === "yes" || args.meet === "true", ...(args.notes ? { notes: args.notes } : {}) });
      console.log(`[calendar] created ${e.calendarId}/${e.id} "${e.title}"`);
      return { action: "refresh" };
    }
    if (verb === "cal-move") {
      if (!args.event) return { action: "error", error: "cal-move needs event=work/<id> or personal/<id>" };
      await updateEvent(args.event, { ...(args.start ? { start: args.start } : {}), ...(args.end ? { end: args.end } : {}), ...(args.title || args.text ? { title: args.title || args.text } : {}) });
      return { action: "refresh" };
    }
    if (verb === "cal-cancel") {
      if (!args.event) return { action: "error", error: "cal-cancel needs event=work/<id> or personal/<id>" };
      await cancelEvent(args.event);
      return { action: "refresh" };
    }
    if (verb === "cal-answer") {
      if (!args.event) return { action: "error", error: "cal-answer needs event=work/<id> or personal/<id>" };
      await answerInvite(args.event, args.answer);
      return { action: "refresh" };
    }
    if (verb === "load-week") {
      const week = args.value || args.week;
      if (!week || !/^\d{4}-W\d{2}$/.test(week)) return null;
      return { action: "load-week", week };
    }
    if (verb === "add-idea") {
      const text = args.text || args.title;
      if (!text) return null;
      const id = createIdea(text);
      return { action: "refresh", added: { kind: "idea", id: Number(id) } };
    }
    if (verb === "promote-idea") {
      const id = args.idea ? Number(args.idea) : null;
      if (!id) return { action: "error", error: "promote-idea needs idea=ID" };
      const ideas = listIdeas();
      const idea = ideas.find((i) => i.id === id);
      if (!idea) return { action: "error", error: `idea#${id} not found` };
      const goalId = args.goal ? Number(args.goal) : null;
      const week = (args.week || isoWeek()) as IsoWeek;
      const taskId = createWeeklyCommitment({ week, title: idea.text, goalId });
      if (!goalId) fileUnassignedCommitment(taskId, idea.text);
      deleteIdea(id);
      return { action: "refresh", week };
    }
    if (verb === "add-commitment") {
      const title = args.text || args.title;
      if (!title) return null;
      const goalId = args.goal ? Number(args.goal) : null;
      const week = (args.week || isoWeek()) as IsoWeek;
      const id = createWeeklyCommitment({ week, title, goalId });
      if (!goalId) fileUnassignedCommitment(id, title);
      return { action: "refresh", week, added: { kind: "commitment", id: Number(id) } };
    }
    if (verb === "done") {
      if (args.commitment) {
        setCommitmentDone(Number(args.commitment), true);
        return { action: "refresh" };
      }
      if (args.kr) {
        setKeyResultDone(Number(args.kr), true);
        return { action: "refresh" };
      }
    }
    if (verb === "add-goal") {
      const title = args.text || args.title;
      if (!title) return null;
      const northStar = args.north || args.northStar || null;
      const targetDate = args.by || args.target || null;
      const id = createGoal({ title, definition: title, northStar, targetDate });
      return { action: "refresh", noteId: id, added: { kind: "goal", id: Number(id) } };
    }
    if (verb === "add-kr") {
      const title = args.text || args.title;
      const goalId = args.goal ? Number(args.goal) : null;
      if (!title || !goalId) return { action: "error", error: `add-kr needs goal=ID and title (got goal=${args.goal}, title=${title || "—"})` };
      // Validate: goal must exist. Without this, SQLite throws raw
      // "FOREIGN KEY constraint failed" and the user gets a wall of
      // unhelpful error bubbles. Guide Claude to re-read the snapshot.
      const goalRow = activeGoals().find((g) => g.id === goalId);
      if (!goalRow) return { action: "error", error: `goal#${goalId} not found in active goals — re-read the snapshot for current IDs and retry` };
      const id = createKeyResult({ goalId, title });
      return { action: "refresh", noteId: id, added: { kind: "kr", id: Number(id) } };
    }
    if (verb === "set-goal") {
      const id = args.goal ? Number(args.goal) : null;
      if (!id) return null;
      const fields: { status?: GoalStatus; title?: string; northStar?: string; targetDate?: string } = {};
      if (args.status) fields.status = args.status as GoalStatus;
      if (args.title) fields.title = args.title;
      if (args.north) fields.northStar = args.north;
      if (args.by) fields.targetDate = args.by;
      patchGoal(id, fields);
      return { action: "refresh" };
    }
    if (verb === "rename-goal") {
      const id = args.goal ? Number(args.goal) : null;
      const title = args.text || args.title;
      if (!id || !title) return { action: "error", error: "rename-goal needs goal=ID and title (after |)" };
      patchGoal(id, { title });
      return { action: "refresh" };
    }
    if (verb === "rename-kr") {
      const id = args.kr ? Number(args.kr) : null;
      const title = args.text || args.title;
      if (!id || !title) return { action: "error", error: "rename-kr needs kr=ID and title (after |)" };
      renameKeyResult(id, title);
      return { action: "refresh" };
    }
    if (verb === "set-kr") {
      const id = args.kr ? Number(args.kr) : null;
      if (!id) return { action: "error", error: "set-kr needs kr=ID" };
      let touched = false;
      if (args.title || args.text) {
        renameKeyResult(id, args.title || args.text || "");
        touched = true;
      }
      if ("by" in args) {
        const v = args.by;
        setKeyResultTargetDate(id, typeof v === "string" && v ? v : null);
        touched = true;
      }
      if (!touched) return { action: "error", error: "set-kr needs at least one of by=YYYY-MM-DD or title=…" };
      return { action: "refresh" };
    }
    if (verb === "rename-commitment") {
      const id = args.commitment ? Number(args.commitment) : null;
      const title = args.text || args.title;
      if (!id || !title) return { action: "error", error: "rename-commitment needs commitment=ID and title (after |)" };
      patchCommitment(id, { title });
      return { action: "refresh" };
    }
    // Park = the drag onto the Parked tab: the task becomes a parked item and
    // leaves the week, instead of the agent duplicating it into Parked.
    if (verb === "park") {
      const id = args.commitment ? Number(args.commitment) : null;
      const c = id ? getCommitment(id) : undefined;
      if (!c) return { action: "error", error: "park needs commitment=ID of an existing task" };
      const ideaId = createIdea(c.title);
      deleteCommitment(c.id);
      return { action: "refresh", week: c.week, added: { kind: "idea", id: Number(ideaId) }, removed: [{ kind: "commitment", id: c.id, title: c.title }] };
    }
    if (verb === "carry-commitment") {
      const id = args.commitment ? Number(args.commitment) : null;
      // Default destination = current ISO week. Caller can pass week=YYYY-Www to override.
      const week = (args.week || isoWeek()) as IsoWeek;
      if (!id) return { action: "error", error: "carry-commitment needs commitment=ID" };
      if (!/^\d{4}-W\d{2}$/.test(week)) return { action: "error", error: `invalid week format: ${week}` };
      if (!carryCommitment(id, week)) return { action: "error", error: "The task could not move. The destination may already contain an occurrence." };
      return { action: "refresh", week };
    }
    if (verb === "remove") {
      if (args.commitment) {
        const c = getCommitment(Number(args.commitment));
        deleteCommitment(Number(args.commitment));
        return { action: "refresh", ...(c ? { removed: [{ kind: "commitment" as const, id: c.id, title: c.title }] } : {}) };
      }
      if (args.kr) {
        deleteKeyResult(Number(args.kr));
        return { action: "refresh" };
      }
      if (args.goal) {
        // For long-term goals "remove" means soft-kill (kept in history).
        patchGoal(Number(args.goal), { status: "killed" });
        return { action: "refresh" };
      }
      if (args.idea) {
        deleteIdea(Number(args.idea));
        return { action: "refresh" };
      }
    }
    if (verb === "rename-idea") {
      const id = args.idea ? Number(args.idea) : null;
      const text = args.text || args.title;
      if (!id || !text) return { action: "error", error: "rename-idea needs idea=ID and text (after |)" };
      renameIdea(id, text);
      return { action: "refresh" };
    }
    // Alias for `remove idea=ID`. Every other entity deletes via `remove-<x>`
    // (remove-grocery, remove-app, remove-note…), so the model naturally writes
    // `remove-idea` too — without this it logged the verb and silently no-op'd.
    if (verb === "remove-idea") {
      const id = args.idea ? Number(args.idea) : null;
      if (!id) return { action: "error", error: "remove-idea needs idea=ID" };
      deleteIdea(id);
      return { action: "refresh" };
    }
    if (verb === "hide-idea") {
      const id = args.idea ? Number(args.idea) : null;
      if (!id) return { action: "error", error: "hide-idea needs idea=ID" };
      setIdeaHidden(id, true);
      return { action: "refresh" };
    }
    if (verb === "show-idea") {
      const id = args.idea ? Number(args.idea) : null;
      if (!id) return { action: "error", error: "show-idea needs idea=ID" };
      setIdeaHidden(id, false);
      return { action: "refresh" };
    }

    if (verb === "rename-section") {
      const section = (args.section || "").toLowerCase();
      const title = (args.text || args.title || "").trim();
      if (!["goals", "week", "ideas"].includes(section))
        return { action: "error", error: "rename-section needs section=goals|week|ideas" };
      if (!title) return { action: "error", error: "rename-section needs a title (after |)" };
      setSetting(`ui.section.${section}.title`, title);
      return { action: "refresh" };
    }

    // ── Grocery verbs (the grocery-keeper acts via these in cockpit chat) ──
    if (verb === "add-grocery") {
      const name = (args.text || args.value || args.name || "").trim();
      if (!name) return { action: "error", error: "add-grocery needs a name (after |)" };
      const days = args.days ? Number(args.days) : null;
      createGroceryItem({ name, shelfLifeDays: Number.isFinite(days) ? days : null });
      return { action: "refresh" };
    }
    if (verb === "set-shelf") {
      if (!args.item) return { action: "error", error: "set-shelf needs item=ID" };
      const days = Number(args.days);
      if (!Number.isFinite(days)) return { action: "error", error: "set-shelf needs days=N" };
      patchGroceryItem(Number(args.item), { shelf_life_days: days });
      return { action: "refresh" };
    }
    if (verb === "mark-bought") {
      if (!args.item) return { action: "error", error: "mark-bought needs item=ID" };
      setGroceryStatus(Number(args.item), "pantry");
      scheduleShelfLifeEstimate();
      return { action: "refresh" };
    }
    if (verb === "mark-used") {
      if (!args.item) return { action: "error", error: "mark-used needs item=ID" };
      setGroceryStatus(Number(args.item), "used");
      return { action: "refresh" };
    }
    if (verb === "to-shopping") {
      // Pantry → shopping: re-buy something that expired or got used up. Keeps
      // the item (and its shelf-life estimate); mark-bought stamps a fresh
      // bought_at when it's purchased again.
      if (!args.item) return { action: "error", error: "to-shopping needs item=ID" };
      setGroceryStatus(Number(args.item), "shopping");
      return { action: "refresh" };
    }
    if (verb === "remove-grocery") {
      if (!args.item) return { action: "error", error: "remove-grocery needs item=ID" };
      deleteGroceryItem(Number(args.item));
      return { action: "refresh" };
    }

    // ── Learn verbs (the learn coach acts via these in cockpit chat) ──
    // Quest = learn_skills row, step = learn_lessons row. The July verb names
    // stay as aliases so older transcripts and voice keep working.
    const learnQuestId = (): number | null => {
      const n = Number(args.quest ?? args.skill);
      return Number.isFinite(n) && n > 0 ? n : null;
    };
    const learnStepId = (): number | null => {
      const n = Number(args.step ?? args.lesson);
      return Number.isFinite(n) && n > 0 ? n : null;
    };
    if (verb === "add-quest" || verb === "add-skill") {
      const topic = (args.topic || args.text || args.value || "").trim();
      if (!topic) return { action: "error", error: "add-quest needs topic=\"...\" (or free text after |)" };
      const running = activeLearnSkill();
      if (running) return { action: "error", error: `One quest at a time: ship or shelve "${running.topic}" (quest#${running.id}) first.` };
      const id = createLearnSkill({
        topic,
        mission: args.outcome ?? args.mission,
        known: args.known,
        success: args.gate ?? args.success,
        weeks: args.weeks ? Number(args.weeks) : null,
      });
      addLearnJournal({ skillId: id, kind: "started", text: `Quest started: ${topic}` });
      scheduleLearnPathFill(id, currentUser());
      return { action: "refresh" };
    }
    if (verb === "add-step" || verb === "add-lesson") {
      const skillId = learnQuestId();
      const title = (args.title || "").trim();
      if (!skillId || !title) return { action: "error", error: "add-step needs quest=ID and title=\"...\" (the action as text after |)" };
      const id = createLearnLesson({ skillId, title, exercise: args.text || args.action || null, bar: args.bar || null, proofKind: args.proof || null });
      if (id == null) return { action: "error", error: `no quest with id ${skillId}` };
      return { action: "refresh" };
    }
    if (verb === "set-step" || verb === "set-lesson") {
      const id = learnStepId();
      if (!id) return { action: "error", error: "set-step needs step=ID" };
      const patch: { title?: string; exercise?: string; bar?: string } = {};
      if (args.title) patch.title = args.title;
      const action = args.text || args.action;
      if (action) patch.exercise = action;
      if (args.bar) patch.bar = args.bar;
      if (!Object.keys(patch).length) return { action: "error", error: "set-step needs title=\"...\", bar=\"...\" and/or the new action as text after |" };
      if (!patchLearnLesson(id, patch)) return { action: "error", error: `no step with id ${id}` };
      return { action: "refresh" };
    }
    if (verb === "prove-step") {
      const id = learnStepId();
      const proof = (args.text || args.proof || "").trim();
      if (!id || !proof) return { action: "error", error: "prove-step needs step=ID and the proof as text after |" };
      if (!submitLearnProof(id, proof, args.url || null)) return { action: "error", error: `no step with id ${id}` };
      scheduleLearnJudge(id, currentUser());
      return { action: "refresh" };
    }
    if (verb === "pass-step" || verb === "done-lesson") {
      const id = learnStepId();
      if (!id) return { action: "error", error: "pass-step needs step=ID" };
      if (!passLearnLesson(id, args.text || null).ok) return { action: "error", error: `no step with id ${id}` };
      return { action: "refresh" };
    }
    if (verb === "miss-step") {
      const id = learnStepId();
      const why = (args.text || args.why || "").trim();
      if (!id || !why) return { action: "error", error: "miss-step needs step=ID and what is missing as text after |" };
      if (!missLearnLesson(id, why)) return { action: "error", error: `no step with id ${id}` };
      return { action: "refresh" };
    }
    if (verb === "skip-step" || verb === "skip-lesson") {
      const id = learnStepId();
      if (!id) return { action: "error", error: "skip-step needs step=ID" };
      if (!setLearnLessonStatus(id, "skipped")) return { action: "error", error: `no step with id ${id}` };
      return { action: "refresh" };
    }
    if (verb === "reopen-step" || verb === "reopen-lesson") {
      const id = learnStepId();
      if (!id) return { action: "error", error: "reopen-step needs step=ID" };
      if (!setLearnLessonStatus(id, "todo")) return { action: "error", error: `no step with id ${id}` };
      patchLearnLesson(id, { verdict: null, verdict_note: null });
      return { action: "refresh" };
    }
    if (verb === "remove-step" || verb === "remove-lesson") {
      const id = learnStepId();
      if (!id) return { action: "error", error: "remove-step needs step=ID" };
      deleteLearnLesson(id);
      return { action: "refresh" };
    }
    if (verb === "unblock") {
      const id = learnStepId();
      if (!id) return { action: "error", error: "unblock needs step=ID (what they're stuck on as text after |)" };
      const step = getLearnLesson(id);
      if (!step) return { action: "error", error: `no step with id ${id}` };
      const stuck = (args.text || "").trim();
      patchLearnLesson(id, { stuck: stuck || null, scroll_status: "pending" });
      addLearnJournal({ skillId: step.skill_id, lessonId: id, kind: "unblock", text: `Asked for a scroll on: ${step.title}${stuck ? ` — ${stuck}` : ""}` });
      scheduleLearnScroll(id, currentUser());
      return { action: "refresh" };
    }
    if (verb === "ship-quest" || verb === "done-skill") {
      const id = learnQuestId();
      if (!id) return { action: "error", error: "ship-quest needs quest=ID" };
      if (!finishLearnSkill(id, "shipped", args.text || null)) return { action: "error", error: `no quest with id ${id}` };
      return { action: "refresh" };
    }
    if (verb === "shelve-quest") {
      const id = learnQuestId();
      const why = (args.text || args.why || "").trim();
      if (!id || !why) return { action: "error", error: "shelve-quest needs quest=ID and a one-line why after |" };
      if (!finishLearnSkill(id, "shelved", why)) return { action: "error", error: `no quest with id ${id}` };
      return { action: "refresh" };
    }
    if (verb === "remove-quest" || verb === "remove-skill") {
      const id = learnQuestId();
      if (!id) return { action: "error", error: "remove-quest needs quest=ID" };
      deleteLearnSkill(id);
      return { action: "refresh" };
    }
    if (verb === "regen-steps" || verb === "regen-path") {
      const id = learnQuestId();
      if (!id || !getLearnSkill(id)) return { action: "error", error: "regen-steps needs quest=ID" };
      patchLearnSkill(id, { path_status: "pending" });
      scheduleLearnPathFill(id, currentUser());
      return { action: "refresh" };
    }

    // ── Publisher verbs (the publisher persona acts via these) ──
    if (verb === "draft-post") {
      if (currentUser() !== OWNER_LOGIN) return { action: "error", error: "publisher is owner-only" };
      const pillar = ["proof", "teach", "take", "story"].includes(args.pillar || "")
        ? (args.pillar as "proof" | "teach" | "take" | "story")
        : undefined;
      const verticals = listPublisherVerticals();
      if (!verticals.length) return { action: "error", error: "publisher isn't set up yet — open the Publisher pane and create a vertical first" };
      // vertical= accepts an ID or a (case-insensitive) name; defaults to the first vertical.
      let vertical = verticals[0]!;
      if (args.vertical) {
        const hit = verticals.find((v) => String(v.id) === args.vertical || v.name.toLowerCase() === args.vertical!.toLowerCase());
        if (!hit) return { action: "error", error: `no vertical "${args.vertical}" — have: ${verticals.map((v) => v.name).join(", ")}` };
        vertical = hit;
      }
      // No pillar given: the writer takes the topic's next format from its results.
      if (!scheduleGroundedDraft(currentUser(), { verticalId: vertical.id, pillar, angle: args.text || undefined, vaultRoot: VAULT_ROOT })) {
        return { action: "error", error: "a draft is already being written, try again in a minute" };
      }
      return { action: "refresh" };
    }
    if (verb === "draft-script") {
      // YouTube script — topic after |, or seed from an existing draft (draft=ID).
      if (currentUser() !== OWNER_LOGIN) return { action: "error", error: "publisher is owner-only" };
      const verticals = listPublisherVerticals();
      if (!verticals.length) return { action: "error", error: "publisher isn't set up yet — open the Publisher pane and create a vertical first" };
      let vertical = verticals[0]!;
      if (args.vertical) {
        const hit = verticals.find((v) => String(v.id) === args.vertical || v.name.toLowerCase() === args.vertical!.toLowerCase());
        if (!hit) return { action: "error", error: `no vertical "${args.vertical}" — have: ${verticals.map((v) => v.name).join(", ")}` };
        vertical = hit;
      }
      const seedId = args.draft ? Number(args.draft) : undefined;
      if (seedId != null && !getPublisherDraft(seedId)) return { action: "error", error: `no draft with id ${seedId}` };
      scheduleYouTubeScript(currentUser(), vertical.id, args.text || undefined, seedId);
      return { action: "refresh" };
    }
    if (verb === "add-draft") {
      // Chat-composed draft: the agent (or the owner dictating) writes the body
      // directly into the queue — no research pass.
      if (currentUser() !== OWNER_LOGIN) return { action: "error", error: "publisher is owner-only" };
      if (!args.text) return { action: "error", error: "add-draft needs the full post text after |" };
      const verticals = listPublisherVerticals();
      const vertical = args.vertical
        ? verticals.find((v) => String(v.id) === args.vertical || v.name.toLowerCase() === args.vertical!.toLowerCase())
        : verticals[0];
      const pillar = ["proof", "teach", "take", "story"].includes(args.pillar || "")
        ? (args.pillar as "proof" | "teach" | "take" | "story")
        : "story";
      createPublisherDraft({ verticalId: vertical?.id ?? null, pillar, body: args.text, language: vertical?.language && vertical.language !== "de+en" ? vertical.language : "de" });
      return { action: "refresh" };
    }
    if (verb === "add-proof") {
      // Something the owner states about his own work goes straight into the proof
      // bank as kept proof: his own word is the evidence.
      if (currentUser() !== OWNER_LOGIN) return { action: "error", error: "publisher is owner-only" };
      if (!args.text) return { action: "error", error: "add-proof needs the claim after |" };
      const verticals = listPublisherVerticals();
      const vertical = args.vertical
        ? verticals.find((v) => String(v.id) === args.vertical || v.name.toLowerCase() === args.vertical!.toLowerCase())
        : undefined;
      if (args.vertical && !vertical) return { action: "error", error: `no topic "${args.vertical}"` };
      const kind = (PROOF_KINDS as string[]).includes(args.kind || "") ? (args.kind as ProofKind) : "result";
      const [title, ...rest] = args.text.split("\n");
      createProof({
        vertical_id: vertical?.id ?? null, kind, title: title!.trim().slice(0, 300), detail: rest.join("\n").trim() || null,
        occurred_on: args.date && /^\d{4}-\d{2}(-\d{2})?$/.test(args.date) ? args.date : null,
        source: "told Mana in chat", shareable: args.shareable !== "no", status: "active",
      });
      return { action: "refresh" };
    }
    if (verb === "approve-draft") {
      if (currentUser() !== OWNER_LOGIN) return { action: "error", error: "publisher is owner-only" };
      const id = args.draft ? Number(args.draft) : null;
      const draft = id ? getPublisherDraft(id) : null;
      if (!id || !draft) return { action: "error", error: "approve-draft needs draft=ID" };
      // Same gate as the editor and the scheduler: say why now, not in a notification later.
      const blockers = draft.format === "yt_script" ? [] : blockersForDraft(draft);
      if (blockers.length) return { action: "error", error: `draft ${id} can't post yet: ${blockers.join("; ")}` };
      void publishDraft(id, currentUser());
      return { action: "refresh" };
    }
    if (verb === "discard-draft") {
      const id = args.draft ? Number(args.draft) : null;
      if (!id) return { action: "error", error: "discard-draft needs draft=ID" };
      if (!patchPublisherDraft(id, { status: "discarded" })) return { action: "error", error: `no draft with id ${id}` };
      return { action: "refresh" };
    }
    if (verb === "set-draft") {
      const id = args.draft ? Number(args.draft) : null;
      if (!id) return { action: "error", error: "set-draft needs draft=ID" };
      const patch: Parameters<typeof patchPublisherDraft>[1] = {};
      // field=title|first_comment puts the text after | there instead of the body.
      if (args.field === "title") patch.source_note = (args.text ?? "").trim().slice(0, 300) || null;
      else if (args.field === "first_comment") patch.first_comment = (args.text ?? "").trim();
      else if (args.text) patch.body = args.text;
      if (args.pillar && ["proof", "teach", "take", "story"].includes(args.pillar)) {
        // Results learn from the format a post went out with, so it's fixed from then on.
        const current = getPublisherDraft(id);
        if ((current?.status === "posted" || current?.status === "posting") && current.pillar !== args.pillar) {
          return { action: "error", error: `draft ${id} is published; its format stays what it went out as` };
        }
        patch.pillar = args.pillar as "proof" | "teach" | "take" | "story";
      }
      if (args.vertical) {
        const vid = Number(args.vertical);
        if (!getPublisherVertical(vid)) return { action: "error", error: `no vertical with id ${args.vertical}` };
        patch.vertical_id = vid;
      }
      if (!Object.keys(patch).length) return { action: "error", error: "set-draft: give new text after |, and/or pillar=, vertical=" };
      if (!patchPublisherDraft(id, patch)) return { action: "error", error: `no draft with id ${id}` };
      return { action: "refresh" };
    }
    if (verb === "improve-draft") {
      // The editor's Improve it, from chat: runs in the background and saves onto the post.
      if (currentUser() !== OWNER_LOGIN) return { action: "error", error: "publisher is owner-only" };
      const id = args.draft ? Number(args.draft) : null;
      const draft = id ? getPublisherDraft(id) : null;
      if (!id || !draft) return { action: "error", error: "improve-draft needs draft=ID" };
      if (draft.status !== "draft" && draft.status !== "approved") return { action: "error", error: `draft ${id} is ${draft.status}; only drafts and approved posts can change` };
      if (!draft.body.trim() && !draft.source_note?.trim() && !args.text) return { action: "error", error: `draft ${id} is empty: say what it should be about after |` };
      if (fixingIds().includes(id)) return { action: "error", error: `Mana is already improving draft ${id}` };
      improveDraftFromChat(currentUser(), id, args.text || "");
      return { action: "refresh" };
    }
    if (verb === "improve-note") {
      // The article pass on a note, from chat: background, saved into the note.
      if (currentUser() !== OWNER_LOGIN) return { action: "error", error: "articles are owner-only" };
      const name = args.note || "";
      if (!noteFilePath(notesRootFor(ownerUser()), name)) return { action: "error", error: "improve-note needs note=<file name>.md" };
      if (improvingNotes.has(name)) return { action: "error", error: `Mana is already working on ${name}` };
      const images = args.images === "replace" || args.images === "remove" ? args.images : "keep";
      const style = args.style && (args.style === "auto" || isImagePreset(args.style)) ? args.style : "auto";
      improveNoteFromChat(currentUser(), name, args.text || "", images, style);
      return { action: "refresh" };
    }
    if (verb === "note-image") {
      if (currentUser() !== OWNER_LOGIN) return { action: "error", error: "articles are owner-only" };
      const name = args.note || "";
      if (!noteFilePath(notesRootFor(ownerUser()), name)) return { action: "error", error: "note-image needs note=<file name>.md" };
      const style = args.style && (args.style === "auto" || isImagePreset(args.style)) ? args.style : "auto";
      void noteImage(currentUser(), name, (args.text || "").slice(0, 500), style, args.at || undefined).catch((e) =>
        runAsUser(OWNER_LOGIN, () => notify({ source: "notes", kind: "notes", title: "Mana couldn't draw the header image for this note.", body: e instanceof Error ? e.message : String(e), action: { type: "note", file: name } })));
      return { action: "refresh" };
    }
    if (verb === "post-from-note") {
      // A LinkedIn post from an article: the note becomes a draft, then Improve it makes it a post.
      if (currentUser() !== OWNER_LOGIN) return { action: "error", error: "publisher is owner-only" };
      const file = noteFilePath(notesRootFor(ownerUser()), args.note || "");
      if (!file) return { action: "error", error: "post-from-note needs note=<file name>.md" };
      let md = "";
      try { md = await fs.readFile(file, "utf8"); } catch { return { action: "error", error: `no note ${args.note}` }; }
      const verticals = listPublisherVerticals();
      const vertical = args.vertical
        ? verticals.find((v) => String(v.id) === args.vertical || v.name.toLowerCase() === args.vertical!.toLowerCase())
        : verticals[0];
      if (!vertical) return { action: "error", error: args.vertical ? `no topic "${args.vertical}"` : "create a Publisher topic first" };
      const id = createPublisherDraft({
        verticalId: vertical.id, pillar: "take", body: md.trim(), sourceNote: titleOf(md) || null,
        language: vertical.language && vertical.language !== "de+en" ? vertical.language : "de",
      });
      improveDraftFromChat(currentUser(), Number(id), `This is one of his blog articles. Turn it into one LinkedIn post: its strongest point, made for the feed, not a summary of the article.${args.text ? ` ${args.text}` : ""}`);
      return { action: "refresh" };
    }
    if (verb === "draft-image") {
      if (currentUser() !== OWNER_LOGIN) return { action: "error", error: "publisher is owner-only" };
      const id = args.draft ? Number(args.draft) : null;
      if (!id || !getPublisherDraft(id)) return { action: "error", error: "draft-image needs draft=ID" };
      const style = args.style && (args.style === "auto" || isImagePreset(args.style)) ? args.style : "";
      if (!startDraftImage(ownerUser(), id, (args.text || "").slice(0, 500), style)) return { action: "error", error: `an image for draft ${id} is already on the way` };
      return { action: "refresh" };
    }
    if (verb === "set-image") {
      if (currentUser() !== OWNER_LOGIN) return { action: "error", error: "publisher is owner-only" };
      const id = args.draft ? Number(args.draft) : null;
      if (!id || !getPublisherDraft(id)) return { action: "error", error: "set-image needs draft=ID" };
      const want = (args.text || args.value || "").trim();
      if (!want) return { action: "error", error: "set-image: after | give words from the library image's name, or none" };
      if (/^(none|remove|no image)$/i.test(want)) {
        patchPublisherDraft(id, { image_url: null });
        return { action: "refresh" };
      }
      const hit = await findLibraryImage(ownerUser(), want);
      if (!hit) return { action: "error", error: `no image in the library matches "${want}"` };
      patchPublisherDraft(id, { image_url: hit });
      return { action: "refresh" };
    }
    if (verb === "reopen-draft" || verb === "unpost-draft") {
      // approved/posted → back to the queue (reopen) / back to approved (unpost)
      const id = args.draft ? Number(args.draft) : null;
      if (!id) return { action: "error", error: `${verb} needs draft=ID` };
      const status = verb === "unpost-draft" ? "approved" as const : "draft" as const;
      if (!patchPublisherDraft(id, { status })) return { action: "error", error: `no draft with id ${id}` };
      return { action: "refresh" };
    }
    if (verb === "mark-posted") {
      // he posted it by hand (copy-post mode) and tells the agent so. An optional
      // url= (or the pasted link after |) lets metrics auto-sync later.
      const id = args.draft ? Number(args.draft) : null;
      if (!id) return { action: "error", error: "mark-posted needs draft=ID" };
      const link = (args.url || args.text || "").trim();
      const posted = getPublisherDraft(id);
      const patch: Parameters<typeof patchPublisherDraft>[1] = { status: "posted", ...(posted ? { hook_used: hookOf(posted.body) } : {}) };
      if (link) { patch.post_url = link; const urn = parsePostUrn(link); if (urn) patch.post_urn = urn; }
      if (!patchPublisherDraft(id, patch)) return { action: "error", error: `no draft with id ${id}` };
      return { action: "refresh" };
    }
    if (verb === "sync-metrics") {
      // pull real impressions/reactions/comments from LinkedIn's Member Post
      // Analytics API. draft=ID syncs one; no arg syncs all recent posts.
      if (currentUser() !== OWNER_LOGIN) return { action: "error", error: "publisher is owner-only" };
      if (!hasLinkedInToken()) return { action: "error", error: "no LinkedIn token set — Publisher panel → posting setup, paste an r_member_postAnalytics token first" };
      const id = args.draft ? Number(args.draft) : null;
      if (id) {
        const r = await syncDraftMetrics(id);
        return r.ok
          ? { action: "refresh" }
          : { action: "error", error: `sync failed: ${r.reason}` };
      }
      await syncAllPublisherMetrics(currentUser());
      return { action: "refresh" };
    }
    if (verb === "delete-draft") {
      const id = args.draft ? Number(args.draft) : null;
      if (!id) return { action: "error", error: "delete-draft needs draft=ID" };
      if (!deletePublisherDraft(id)) return { action: "error", error: `no draft with id ${id}` };
      return { action: "refresh" };
    }
    if (verb === "set-metrics") {
      // hand-logged LinkedIn numbers, relayed through chat
      const id = args.draft ? Number(args.draft) : null;
      if (!id) return { action: "error", error: "set-metrics needs draft=ID" };
      const patch: Parameters<typeof patchPublisherDraft>[1] = {};
      for (const k of ["impressions", "reactions", "comments", "leads"] as const) {
        if (args[k] !== undefined) patch[k] = Math.max(0, Math.round(Number(args[k]) || 0));
      }
      if (!Object.keys(patch).length) return { action: "error", error: "set-metrics: give impressions= reactions= comments= leads=" };
      if (!patchPublisherDraft(id, patch)) return { action: "error", error: `no draft with id ${id}` };
      return { action: "refresh" };
    }

    if (verb === "add-vertical") {
      if (currentUser() !== OWNER_LOGIN) return { action: "error", error: "publisher is owner-only" };
      const name = (args.name || args.text || args.value || "").trim();
      if (!name) return { action: "error", error: "add-vertical needs a name (after |)" };
      createPublisherVertical({ name, language: args.language, formality: args.formality });
      return { action: "refresh" };
    }
    if (verb === "set-vertical") {
      // Chat-driven setup: short fields as kv args, long ones (voice samples,
      // proofs…) via field=<name> with the value after the pipe.
      if (currentUser() !== OWNER_LOGIN) return { action: "error", error: "publisher is owner-only" };
      const id = args.vertical ? Number(args.vertical) : null;
      if (!id || !getPublisherVertical(id)) return { action: "error", error: "set-vertical needs vertical=ID (IDs are in live-state)" };
      const TEXT_FIELDS = ["name", "audience", "offer", "voice_samples", "proofs", "opinions", "cta", "extra", "language", "formality", "image_style", "image_dna", "image_ref_url"] as const;
      const patch: Parameters<typeof patchPublisherVertical>[1] = {};
      for (const f of TEXT_FIELDS) {
        if (args[f] !== undefined && f !== ("field" as string)) patch[f] = args[f] as string;
      }
      if (args.field && args.text !== undefined) {
        const f = args.field as string;
        if ((TEXT_FIELDS as readonly string[]).includes(f)) (patch as Record<string, string>)[f] = args.text;
        else return { action: "error", error: `set-vertical field=${f} — valid: ${TEXT_FIELDS.join(", ")}, posts_per_week, draft_hour, enabled` };
      }
      if (args.posts_per_week) patch.posts_per_week = Math.max(1, Math.min(7, Number(args.posts_per_week) || 4));
      if (args.draft_hour) patch.draft_hour = Math.max(0, Math.min(23, Number(args.draft_hour) || 7));
      if (args.draft_days !== undefined) {
        const days = [...new Set(String(args.draft_days).split(",").map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))];
        patch.draft_days = days.length ? days.join(",") : null;
      }
      if (args.enabled !== undefined) patch.enabled = args.enabled === "0" || args.enabled === "false" ? 0 : 1;
      if (args.image_enabled !== undefined) patch.image_enabled = args.image_enabled === "0" || args.image_enabled === "false" ? 0 : 1;
      if (patch.language && !/^[\p{L} +-]{2,30}$/u.test(patch.language)) return { action: "error", error: "language must be a short name or code, e.g. en, de, tr, Spanish" };
      if (patch.formality && !["du", "sie"].includes(patch.formality)) return { action: "error", error: "formality must be du or sie" };
      if (!Object.keys(patch).length) return { action: "error", error: "set-vertical: nothing to set" };
      patchPublisherVertical(id, patch);
      return { action: "refresh" };
    }

    if (verb === "remove-vertical") {
      if (currentUser() !== OWNER_LOGIN) return { action: "error", error: "publisher is owner-only" };
      const id = args.vertical ? Number(args.vertical) : null;
      if (!id) return { action: "error", error: "remove-vertical needs vertical=ID" };
      if (!deletePublisherVertical(id)) return { action: "error", error: `no vertical with id ${id}` };
      return { action: "refresh" };
    }
    if (verb === "set-posting") {
      if (currentUser() !== OWNER_LOGIN) return { action: "error", error: "publisher is owner-only" };
      if (args.url === undefined && args.secret === undefined) return { action: "error", error: "set-posting needs url= (and optionally secret=)" };
      if (args.url !== undefined) setSetting("publisher.webhook_url", args.url);
      if (args.secret !== undefined) setSetting("publisher.webhook_secret", args.secret);
      return { action: "refresh" };
    }

    // ── Members (owner asks the house agent to let someone in) ──
    if (verb === "add-member") {
      // Ops dispatch is persona/user-agnostic, but granting access is owner
      // business: a member emitting this verb gets refused.
      if (currentUser() !== OWNER_LOGIN) return { action: "error", error: "add-member is owner-only" };
      try {
        const m = members.add({ email: args.email || args.text || args.value, name: args.name, ai: args.ai });
        logAudit({ tool: "member-added", params: { login: m.login, ai: m.ai, via: "ops" } });
        return { action: "refresh" };
      } catch (e) {
        return { action: "error", error: e instanceof MemberError ? e.message : String(e) };
      }
    }

    // ── Office verbs (the office-keeper acts via these in cockpit chat) ──
    if (verb === "add-app") {
      const name = (args.text || args.value || args.name || "").trim();
      if (!name) return { action: "error", error: "add-app needs a name (after |)" };
      createOfficeApp({
        name,
        path: args.path || null,
        purpose: args.purpose || null,
        goal: args.goal || null,
        stack: args.stack || null,
        status: isOfficeStatus(args.status) ? args.status : undefined,
      });
      return { action: "refresh" };
    }
    if (verb === "set-app") {
      const id = args.app ? Number(args.app) : null;
      if (!id) return { action: "error", error: "set-app needs app=ID" };
      const patch: Record<string, string> = {};
      for (const k of ["name", "path", "purpose", "goal", "stack", "repo"] as const) {
        if (args[k] !== undefined) patch[k] = args[k] as string;
      }
      if (args.text) patch.purpose = args.text; // free text after | → purpose
      if (args.status) {
        if (!isOfficeStatus(args.status)) return { action: "error", error: `invalid status: ${args.status}` };
        patch.status = args.status;
      }
      if (!Object.keys(patch).length) return { action: "error", error: "set-app needs at least one field" };
      patchOfficeApp(id, patch);
      return { action: "refresh" };
    }
    if (verb === "remove-app") {
      if (!args.app) return { action: "error", error: "remove-app needs app=ID" };
      deleteOfficeApp(Number(args.app));
      return { action: "refresh" };
    }

    // ── Finance verbs (the finance-keeper acts via these in cockpit chat) ──
    if (verb === "add-transaction") {
      const amount = Number(args.amount);
      if (!Number.isFinite(amount) || amount <= 0) return { action: "error", error: "add-transaction needs amount=N (positive)" };
      const type: FinanceTxType = args.type === "income" ? "income" : "expense";
      const today = new Date().toISOString().slice(0, 10);
      const date = args.date && /^\d{4}-\d{2}-\d{2}$/.test(args.date) ? args.date : today;
      const currency = (args.currency || getBaseCurrency()).toUpperCase();
      let categoryId: number | null = null;
      if (type === "expense" && args.category) {
        // Chat NEVER creates categories. Match an existing one (active or
        // archived, case-insensitive); if none fits, log it uncategorized
        // rather than spawning a near-duplicate like "Dining" vs "Dining Out".
        const existing = findFinanceCategoryByName(args.category);
        categoryId = existing ? existing.id : null;
      }
      let accountId: number | null = null;
      if (args.account) {
        const acct = findFinanceAccountByName(args.account);
        if (acct) accountId = acct.id;
      }
      createFinanceTransaction({
        type, date, originalAmount: amount, originalCurrency: currency,
        categoryId, accountId,
        name: args.text || args.name || null,
        source: type === "income" ? (args.source || null) : null,
        notes: args.notes || null,
      });
      return { action: "refresh" };
    }
    if (verb === "remove-transaction") {
      if (!args.id) return { action: "error", error: "remove-transaction needs id=ID" };
      deleteFinanceTransaction(Number(args.id));
      return { action: "refresh" };
    }
    if (verb === "set-budget") {
      if (!args.category || args.amount === undefined) return { action: "error", error: "set-budget needs category=NAME and amount=N" };
      const amount = Number(args.amount);
      if (!Number.isFinite(amount)) return { action: "error", error: "set-budget amount must be a number" };
      const cat = findFinanceCategoryByName(args.category);
      const categoryId = cat ? cat.id : createFinanceCategory({ name: args.category });
      const month = args.month && /^\d{4}-\d{2}$/.test(args.month) ? args.month : new Date().toISOString().slice(0, 7);
      setFinanceBudget({ month, categoryId, amount });
      return { action: "refresh" };
    }
    if (verb === "add-category") {
      const name = (args.text || args.name || "").trim();
      if (!name) return { action: "error", error: "add-category needs a name" };
      createFinanceCategory({ name, icon: args.icon || null });
      return { action: "refresh" };
    }
    if (verb === "archive-category") {
      const id = args.id ? Number(args.id) : (args.category ? findFinanceCategoryByName(args.category)?.id : null);
      if (!id) return { action: "error", error: "archive-category needs id=ID or category=NAME" };
      patchFinanceCategory(id, { active: 0 });
      return { action: "refresh" };
    }
    if (verb === "add-account") {
      const name = (args.text || args.name || "").trim();
      if (!name) return { action: "error", error: "add-account needs a name" };
      if (!args.currency) return { action: "error", error: "add-account needs currency=CODE" };
      createFinanceAccount({ name, currency: args.currency, type: args.type === "debt" ? "debt" : "asset" });
      return { action: "refresh" };
    }
    if (verb === "set-balance") {
      if (!args.account || args.amount === undefined) return { action: "error", error: "set-balance needs account=NAME and amount=N" };
      const acct = findFinanceAccountByName(args.account);
      if (!acct) return { action: "error", error: `account "${args.account}" not found — add it first with add-account` };
      const amount = Number(args.amount);
      if (!Number.isFinite(amount)) return { action: "error", error: "set-balance amount must be a number" };
      const date = args.date && /^\d{4}-\d{2}-\d{2}$/.test(args.date) ? args.date : new Date().toISOString().slice(0, 10);
      setNetworthBalance({ date, accountId: acct.id, originalAmount: amount, originalCurrency: args.currency?.toUpperCase() || acct.currency });
      return { action: "refresh" };
    }
    if (verb === "add-recurring") {
      const name = (args.text || args.name || "").trim();
      const amount = Number(args.amount);
      if (!name || !Number.isFinite(amount) || amount <= 0) return { action: "error", error: "add-recurring needs a name and amount=N" };
      const type: FinanceTxType = args.type === "income" ? "income" : "expense";
      let categoryId: number | null = null;
      if (type === "expense" && args.category) {
        const cat = findFinanceCategoryByName(args.category); // match existing only; never create from chat
        categoryId = cat ? cat.id : null;
      }
      const freq = args.frequency === "weekly" || args.frequency === "quarterly" || args.frequency === "yearly" ? args.frequency : "monthly";
      const start = args.start && /^\d{4}-\d{2}-\d{2}$/.test(args.start) ? args.start : new Date().toISOString().slice(0, 10);
      createFinanceRecurring({
        name, type, categoryId, frequency: freq,
        originalAmount: amount, originalCurrency: (args.currency || getBaseCurrency()).toUpperCase(),
        startDate: start, endDate: args.end || null,
      });
      return { action: "refresh" };
    }
    if (verb === "remove-recurring") {
      if (!args.id) return { action: "error", error: "remove-recurring needs id=ID" };
      deleteFinanceRecurring(Number(args.id));
      return { action: "refresh" };
    }
    if (verb === "set-base-currency") {
      if (!args.currency) return { action: "error", error: "set-base-currency needs currency=CODE" };
      setBaseCurrency(args.currency);
      return { action: "refresh" };
    }

    // ── Circle verbs (the circle-keeper acts via these in cockpit chat) ──
    if (verb === "add-person") {
      const name = (args.text || args.value || args.name || "").trim();
      if (!name) return { action: "error", error: "add-person needs a name (after |)" };
      createPerson({
        name,
        circle: args.circle || null,
        company: args.company || null,
        title: args.title || null,
        location: args.location || null,
        email: args.email || null,
        phone: args.phone || null,
        bio: args.bio || null,
        tags: args.tags ? args.tags.split(",").map((t) => t.trim()).filter(Boolean) : null,
      });
      return { action: "refresh" };
    }
    if (verb === "set-person") {
      const id = args.person ? Number(args.person) : null;
      if (!id) return { action: "error", error: "set-person needs person=ID" };
      const patch: Record<string, string | number | null> = {};
      for (const k of ["company", "title", "location", "email", "phone"] as const) {
        if (args[k] !== undefined) patch[k] = args[k] || null;
      }
      // Name can arrive as name="…" OR as the free text after the pipe (the way
      // add-person takes it) — the keeper reaches for the pipe out of habit.
      // Either works; a person is never left nameless.
      const newName = (args.name !== undefined ? String(args.name) : (args.text || args.value || "")).trim();
      if (newName) patch.name = newName;
      if (args.circle !== undefined) patch.circle_id = resolveCircleId(args.circle);
      if (args["next-meet"] !== undefined) {
        const v = args["next-meet"];
        patch.next_meet_date = v === "none" ? null : /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
      }
      if (args["last-met"] !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(args["last-met"])) {
        patch.last_met_at = Math.floor(new Date(args["last-met"] + "T12:00:00").getTime() / 1000);
      }
      if (!Object.keys(patch).length) return { action: "error", error: "set-person needs at least one field" };
      patchPerson(id, patch);
      return { action: "refresh" };
    }
    // Bio is long free text — set it via the pipe (everything after | is the bio),
    // not a key=value (the parser would keep only the first word).
    if (verb === "set-bio") {
      if (!args.person) return { action: "error", error: "set-bio needs person=ID" };
      const bio = (args.text || args.value || "").trim();
      patchPerson(Number(args.person), { bio: bio || null });
      return { action: "refresh" };
    }
    // Set a contact's photo from the image the user just attached in chat.
    if (verb === "set-photo") {
      if (!args.person) return { action: "error", error: "set-photo needs person=ID" };
      const imgPath = getCircleLastImage();
      if (!imgPath) return { action: "error", error: "no image attached — paste an image in this chat first" };
      try {
        const buf = await fs.readFile(imgPath);
        const ext = path.extname(imgPath).slice(1).toLowerCase();
        const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext || "png"}`;
        patchPerson(Number(args.person), { photo: `data:${mime};base64,${buf.toString("base64")}` });
        return { action: "refresh" };
      } catch {
        return { action: "error", error: "couldn't read the attached image" };
      }
    }
    if (verb === "remove-person") {
      if (!args.person) return { action: "error", error: "remove-person needs person=ID" };
      deletePerson(Number(args.person));
      return { action: "refresh" };
    }
    // Navigation, not mutation: opens a contact's profile in the right pane so
    // the keeper can "take me to Oguz" instead of telling the owner to tap the
    // list. The client (circle-section) reacts to {action:"open-person"}.
    if (verb === "open-person" || verb === "show-person" || verb === "goto-person") {
      const id = args.person ? Number(args.person) : null;
      if (!id) return { action: "error", error: "open-person needs person=ID" };
      if (!getPersonDetail(id)) return { action: "error", error: `no person with id ${id}` };
      setCircleFocus(id);
      return { action: "open-person", person: id };
    }
    if (verb === "add-fact") {
      if (!args.person) return { action: "error", error: "add-fact needs person=ID" };
      const value = (args.text || args.value || "").trim();
      if (!value) return { action: "error", error: "add-fact needs a value (after |)" };
      addFact(Number(args.person), value, args.label || null);
      return { action: "refresh" };
    }
    if (verb === "remove-fact") {
      if (!args.fact) return { action: "error", error: "remove-fact needs fact=ID" };
      deleteFact(Number(args.fact));
      return { action: "refresh" };
    }
    if (verb === "add-note") {
      if (!args.person) return { action: "error", error: "add-note needs person=ID" };
      const body = (args.text || args.value || "").trim();
      if (!body) return { action: "error", error: "add-note needs a body (after |)" };
      addNote(Number(args.person), body, args.kind === "diary" ? "diary" : "talk", args.date || null, args.title || null);
      return { action: "refresh" };
    }
    if (verb === "add-action") {
      if (!args.person) return { action: "error", error: "add-action needs person=ID" };
      const body = (args.text || args.value || "").trim();
      if (!body) return { action: "error", error: "add-action needs a body (after |)" };
      addAction(Number(args.person), body);
      return { action: "refresh" };
    }
    if (verb === "done-action") {
      if (!args.action) return { action: "error", error: "done-action needs action=ID" };
      setActionDone(Number(args.action), true);
      return { action: "refresh" };
    }
    if (verb === "add-circle") {
      const name = (args.text || args.value || args.name || "").trim();
      if (!name) return { action: "error", error: "add-circle needs a name (after |)" };
      createCircle(name);
      return { action: "refresh" };
    }
    if (verb === "edit-fact") {
      if (!args.fact) return { action: "error", error: "edit-fact needs fact=ID" };
      const patch: { label?: string | null; value?: string } = {};
      if (args.label !== undefined) patch.label = args.label || null;
      if (args.text || args.value) patch.value = (args.text || args.value) as string;
      if (!Object.keys(patch).length) return { action: "error", error: "edit-fact needs label= or a value (after |)" };
      updateFact(Number(args.fact), patch);
      return { action: "refresh" };
    }
    if (verb === "edit-note") {
      if (!args.note) return { action: "error", error: "edit-note needs note=ID" };
      const patch: { title?: string | null; body?: string; kind?: "talk" | "diary"; occurred_on?: string | null } = {};
      if (args.title !== undefined) patch.title = args.title || null;
      if (args.text || args.value) patch.body = (args.text || args.value) as string;
      if (args.kind === "talk" || args.kind === "diary") patch.kind = args.kind;
      if (args.date !== undefined) patch.occurred_on = args.date || null;
      if (!Object.keys(patch).length) return { action: "error", error: "edit-note needs a field" };
      updateNote(Number(args.note), patch);
      return { action: "refresh" };
    }
    if (verb === "remove-note") {
      if (!args.note) return { action: "error", error: "remove-note needs note=ID" };
      deleteNote(Number(args.note));
      return { action: "refresh" };
    }
    if (verb === "edit-action") {
      if (!args.action) return { action: "error", error: "edit-action needs action=ID" };
      const body = (args.text || args.value || "").trim();
      if (args.done !== undefined) setActionDone(Number(args.action), args.done !== "false" && args.done !== "0");
      if (body) updateActionBody(Number(args.action), body);
      if (args.done === undefined && !body) return { action: "error", error: "edit-action needs done= or a new body (after |)" };
      return { action: "refresh" };
    }
    if (verb === "remove-action") {
      if (!args.action) return { action: "error", error: "remove-action needs action=ID" };
      deleteAction(Number(args.action));
      return { action: "refresh" };
    }
    if (verb === "mark-talked") {
      if (!args.person) return { action: "error", error: "mark-talked needs person=ID" };
      const ts = args.date && /^\d{4}-\d{2}-\d{2}$/.test(args.date)
        ? Math.floor(new Date(args.date + "T12:00:00").getTime() / 1000)
        : Math.floor(Date.now() / 1000);
      patchPerson(Number(args.person), { last_talked_at: ts });
      return { action: "refresh" };
    }
    if (verb === "set-tags") {
      if (!args.person) return { action: "error", error: "set-tags needs person=ID" };
      const raw = (args.text || args.value || "").trim();
      const tags = raw ? raw.split(",").map((t) => t.trim()).filter(Boolean) : [];
      patchPerson(Number(args.person), { tags: tags.length ? JSON.stringify(tags) : null });
      return { action: "refresh" };
    }
    if (verb === "rename-circle") {
      if (!args.circle) return { action: "error", error: "rename-circle needs circle=ID" };
      const name = (args.text || args.value || "").trim();
      if (!name) return { action: "error", error: "rename-circle needs a new name (after |)" };
      renameCircle(Number(args.circle), name);
      return { action: "refresh" };
    }
    if (verb === "remove-circle") {
      if (!args.circle) return { action: "error", error: "remove-circle needs circle=ID" };
      deleteCircle(Number(args.circle));
      return { action: "refresh" };
    }
    // Membership: a person can sit in several circles. add-to-circle is
    // additive (resolveCircleId creates the circle if the name is new);
    // set-person circle= still MOVES (replaces the primary). remove takes a
    // name or id and never creates.
    if (verb === "add-to-circle") {
      if (!args.person) return { action: "error", error: "add-to-circle needs person=ID" };
      const cid = resolveCircleId(args.circle == null ? null : String(args.circle));
      if (cid == null) return { action: "error", error: "add-to-circle needs circle=NAME or circle=ID" };
      addPersonToCircle(Number(args.person), cid);
      return { action: "refresh" };
    }
    if (verb === "remove-from-circle") {
      if (!args.person) return { action: "error", error: "remove-from-circle needs person=ID" };
      if (!args.circle) return { action: "error", error: "remove-from-circle needs circle=NAME or circle=ID" };
      const raw = String(args.circle).trim();
      const cid = /^\d+$/.test(raw)
        ? Number(raw)
        : (listCircles().find((c) => c.name.toLowerCase() === raw.toLowerCase())?.id ?? null);
      if (cid == null) return { action: "error", error: `no circle named "${raw}"` };
      removePersonFromCircle(Number(args.person), cid);
      return { action: "refresh" };
    }
  } catch (e) {
    return { action: "error", error: e instanceof Error ? e.message : String(e) };
  }
  return null;
}

// ── Finance derive-on-read helpers ──────────────────────────────────────────
// Base-currency values are never stored; we compute them here against the
// finance_fx_rates cache (lib/fx.ts), prefetching any missing rates first.
type TxWithBase = FinanceTransactionRow & { base: number | null; baseCurrency: string };

async function attachBaseToTxns(txns: FinanceTransactionRow[]): Promise<TxWithBase[]> {
  const base = getBaseCurrency();
  await ensureRates(txns.map((t): FxNeed => ({ date: t.date, from: t.original_currency, to: base })));
  return txns.map((t) => ({ ...t, base: toBaseCached(t.original_amount, t.original_currency, t.date, base), baseCurrency: base }));
}

async function buildBudgetView(month: string) {
  const base = getBaseCurrency();
  fireRecurringDue(); // lazy catch-up: log any recurring items due since last open
  copyBudgetForward(month); // seed a fresh month from the previous one
  // Include archived categories: archiving is a visibility flag only, so their
  // budgets/spend still count in every total. The client hides archived rows
  // from the editable list but counts them in totals + the donut.
  const cats = listFinanceCategories(true);
  const budgetByCat = new Map<number, number>();
  for (const b of listFinanceBudgets(month)) budgetByCat.set(b.category_id, b.amount);
  const txns = await attachBaseToTxns(listFinanceTransactions({ month }));
  const spentByCat = new Map<number, number>();
  let incomeActual = 0;
  for (const t of txns) {
    if (t.base == null) continue;
    if (t.type === "income") incomeActual += t.base;
    else if (t.category_id != null) spentByCat.set(t.category_id, (spentByCat.get(t.category_id) ?? 0) + t.base);
  }
  // Committed = this month's recurring not yet logged (expected income/expense).
  const committed = committedForMonth(month);
  await ensureRates(committed.map((c): FxNeed => ({ date: c.date, from: c.rec.original_currency, to: base })));
  const committedByCat = new Map<number, number>();
  let incomeCommitted = 0;
  const incomeCommittedItems: Array<{ name: string; date: string; base: number; recurring_id: number }> = [];
  for (const c of committed) {
    const amt = toBaseCached(c.rec.original_amount, c.rec.original_currency, c.date, base);
    if (amt == null) continue;
    if (c.rec.type === "income") {
      incomeCommitted += amt;
      incomeCommittedItems.push({ name: c.rec.name, date: c.date, base: amt, recurring_id: c.rec.id });
    } else if (c.rec.category_id != null) committedByCat.set(c.rec.category_id, (committedByCat.get(c.rec.category_id) ?? 0) + amt);
  }
  incomeCommittedItems.sort((a, b) => a.date.localeCompare(b.date));

  // Prepay toggle: when on, treat this month's recurring EXPENSES as already
  // paid from day one — fold each category's committed amount into spent and
  // zero the pending amount, so spent/totalSpent/leftToSpend/donut all read as
  // settled. Off (default) keeps the today-view: committed shows as a pending
  // "+€X" indicator that lands when it hits the bank. Expenses only; recurring
  // income already counts toward the income total + leftToSpend either way.
  const recurringAsPaid = getFinanceSetting("recurring_as_paid") === "1";
  const categories = cats.map((c) => {
    const spent = spentByCat.get(c.id) ?? 0;
    const committedAmt = committedByCat.get(c.id) ?? 0;
    return {
      id: c.id, name: c.name, icon: c.icon, active: c.active,
      budget: budgetByCat.get(c.id) ?? 0,
      spent: recurringAsPaid ? spent + committedAmt : spent,
      committed: recurringAsPaid ? 0 : committedAmt,
    };
  });
  const totalBudget = categories.reduce((s, c) => s + c.budget, 0);
  const totalSpent = categories.reduce((s, c) => s + c.spent, 0);
  const totalCommitted = categories.reduce((s, c) => s + c.committed, 0);

  // Savings goal for this month (imported from SB as `savings_goal:YYYY-MM`).
  const goalRaw = getFinanceSetting(`savings_goal:${month}`);
  const savingsGoal = goalRaw != null && goalRaw !== "" && Number.isFinite(Number(goalRaw)) ? Number(goalRaw) : null;

  // Fixed Payments: this month's recurring EXPENSE schedule (fired or not).
  const occ = occurrencesForMonth(month).filter((o) => o.rec.type === "expense");
  await ensureRates(occ.map((o): FxNeed => ({ date: o.date, from: o.rec.original_currency, to: base })));
  const catNameById = new Map(cats.map((c) => [c.id, c.name]));
  const fixedItems = occ
    .map((o) => ({
      name: o.rec.name,
      date: o.date,
      category: o.rec.category_id != null ? catNameById.get(o.rec.category_id) ?? null : null,
      base: toBaseCached(o.rec.original_amount, o.rec.original_currency, o.date, base) ?? 0,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const fixedTotal = fixedItems.reduce((s, i) => s + i.base, 0);

  return {
    month, baseCurrency: base,
    income: { actual: incomeActual, committed: incomeCommitted, committedItems: incomeCommittedItems },
    categories, totalBudget, totalSpent, totalCommitted,
    // Income (received + expected recurring) minus what's actually spent.
    // Upcoming fixed payments live in the Fixed Payments card, not silently
    // reserved here, so this number stays intuitive.
    leftToSpend: incomeActual + incomeCommitted - totalSpent,
    toAllocate: incomeActual + incomeCommitted - totalBudget,
    savingsGoal,
    fixedPayments: { count: fixedItems.length, total: fixedTotal, items: fixedItems },
  };
}

// Annual view: per-month income / spent / saved across a calendar year, plus
// per-category monthly spend for the stacked bar. Built from real transactions
// (derive-on-read FX), so it's only meaningful once history exists.
async function buildYearView(year: number) {
  const base = getBaseCurrency();
  const ym = (m: number) => `${year}-${String(m).padStart(2, "0")}`;
  const txns = await attachBaseToTxns(listFinanceTransactions().filter((t) => t.date.slice(0, 4) === String(year)));
  const cats = listFinanceCategories(true);
  const catMeta = new Map(cats.map((c) => [c.id, { name: c.name, icon: c.icon }]));

  const months = Array.from({ length: 12 }, (_, i) => ({ month: ym(i + 1), income: 0, spent: 0, saved: 0 }));
  // category_id -> 12-slot monthly spend
  const byCat = new Map<number, number[]>();
  for (const t of txns) {
    if (t.base == null) continue;
    const mi = Number(t.date.slice(5, 7)) - 1;
    if (mi < 0 || mi > 11) continue;
    if (t.type === "income") months[mi]!.income += t.base;
    else if (t.category_id != null) {
      // Only categorized expenses count as spending. Uncategorized expense rows
      // in the imported data are asset sales / transfers (e.g. "Crypto sale"),
      // not consumption — they belong to net worth, not the budget.
      months[mi]!.spent += t.base;
      if (!byCat.has(t.category_id)) byCat.set(t.category_id, Array(12).fill(0));
      byCat.get(t.category_id)![mi]! += t.base;
    }
  }

  // Recurring income (e.g. Salary) that hasn't auto-logged yet still counts as
  // that month's income — mirror the budget tab's committed-income treatment.
  // committedForMonth only returns unfired periods, so no double-count once it
  // does auto-log.
  // Only up to the current month — don't project income into future months.
  const nowYm = new Date().toISOString().slice(0, 7);
  const ciOccs: Array<{ mi: number; rec: FinanceRecurringRow; date: string }> = [];
  for (let m = 1; m <= 12; m++) {
    if (ym(m) > nowYm) break;
    for (const c of committedForMonth(ym(m))) {
      if (c.rec.type === "income") ciOccs.push({ mi: m - 1, rec: c.rec, date: c.date });
    }
  }
  await ensureRates(ciOccs.map((c): FxNeed => ({ date: c.date, from: c.rec.original_currency, to: base })));
  for (const c of ciOccs) {
    const amt = toBaseCached(c.rec.original_amount, c.rec.original_currency, c.date, base);
    if (amt != null) months[c.mi]!.income += amt;
  }
  for (const m of months) m.saved = m.income - m.spent;

  const categories = [...byCat.entries()]
    .map(([id, monthly]) => ({
      id,
      name: catMeta.get(id)?.name ?? "Uncategorized",
      icon: catMeta.get(id)?.icon ?? null,
      monthly,
      total: monthly.reduce((s, n) => s + n, 0),
    }))
    .sort((a, b) => b.total - a.total);

  const income = months.reduce((s, m) => s + m.income, 0);
  const spent = months.reduce((s, m) => s + m.spent, 0);
  const saved = income - spent;
  return {
    year, baseCurrency: base, months, categories,
    totals: { income, spent, saved, savingsRate: income > 0 ? saved / income : 0 },
  };
}

// Net worth for a viewed MONTH. Daily snapshots: each account's shown balance is
// its latest snapshot dated on/before the end of that month (carry-forward).
// Accounts are grouped into buckets (Liquid Assets / Investments / Physical
// Assets / Debts); debts subtract. Also returns the month-over-month total series.
const NW_BUCKETS = ["Liquid Assets", "Investments", "Physical Assets", "Debts"];

async function buildNetworthView(month: string) {
  const base = getBaseCurrency();
  const accounts = listFinanceAccounts(true);
  const acctById = new Map<number, FinanceAccountRow>(accounts.map((a) => [a.id, a]));
  const snaps = listNetworthSnapshots(); // ordered by date asc
  await ensureRates(snaps.map((s): FxNeed => ({ date: s.date, from: s.original_currency, to: base })));

  // An account's last-recorded month. It must NOT carry forward past this — a
  // closed account stops contributing after the month it was last updated.
  const lastMonthOf = new Map<number, string>();
  for (const s of snaps) {
    const m = s.date.slice(0, 7);
    const cur = lastMonthOf.get(s.account_id);
    if (!cur || m > cur) lastMonthOf.set(s.account_id, m);
  }

  // Latest snapshot per account on/before the target month (carry-forward WITHIN
  // the account's lifetime). Accounts whose last snapshot predates the target
  // month by more than the grace window are dropped as closed. The grace window
  // (not just "== target month") is what lets an account you update sporadically
  // (every few weeks, not every calendar month) keep contributing instead of
  // vanishing the moment someone else's update advances the "latest data month".
  const CARRY_FORWARD_GRACE_MONTHS = 6;
  const monthsBefore = (targetMonth: string, n: number) => {
    const [y, m] = targetMonth.split("-").map(Number);
    const d = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1 - n, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  };
  const asOf = (targetMonth: string) => {
    const latest = new Map<number, { date: string; amount: number; currency: string }>();
    for (const s of snaps) {
      if (s.date.slice(0, 7) <= targetMonth) {
        latest.set(s.account_id, { date: s.date, amount: s.original_amount, currency: s.original_currency });
      }
    }
    const cutoff = monthsBefore(targetMonth, CARRY_FORWARD_GRACE_MONTHS);
    for (const id of [...latest.keys()]) {
      if ((lastMonthOf.get(id) ?? "") < cutoff) latest.delete(id);
    }
    return latest;
  };

  const signed = (a: FinanceAccountRow, baseAmt: number) => (a.type === "debt" ? -baseAmt : baseAmt);

  // The viewed month's picture: carry last month's accounts + amounts forward as
  // the base (so a fresh month is pre-filled to update in place), then overlay
  // whatever has actually been entered in the viewed month. Updating one account
  // therefore doesn't drop the rest. Zeroed accounts drop out — zeroing is how
  // you close an account. "Last month" = the most recent month that has entries.
  const monthsWithData = new Set(snaps.map((s) => s.date.slice(0, 7)));
  const prevDataMonth = [...monthsWithData].filter((m) => m < month).sort().pop();
  const latest = new Map<number, { date: string; amount: number; currency: string }>();
  if (prevDataMonth) for (const [id, bal] of asOf(prevDataMonth)) latest.set(id, bal);
  for (const s of snaps) {
    if (s.date.slice(0, 7) === month) {
      latest.set(s.account_id, { date: s.date, amount: s.original_amount, currency: s.original_currency });
    }
  }
  for (const [id, bal] of [...latest]) {
    if (bal.amount === 0) latest.delete(id);
  }
  const groupMap = new Map<string, { bucket: string; total: number; accounts: Array<Record<string, unknown>> }>();
  let total = 0;
  for (const [acctId, bal] of latest) {
    const a = acctById.get(acctId);
    if (!a) continue;
    const baseAmt = toBaseCached(bal.amount, bal.currency, bal.date, base);
    const s = signed(a, baseAmt ?? 0);
    total += s;
    const bucket = a.bucket && NW_BUCKETS.includes(a.bucket) ? a.bucket : "Other";
    if (!groupMap.has(bucket)) groupMap.set(bucket, { bucket, total: 0, accounts: [] });
    const g = groupMap.get(bucket)!;
    g.total += s;
    g.accounts.push({ id: a.id, name: a.name, subtype: a.subtype, type: a.type, currency: a.currency, original: bal.amount, base: baseAmt, asOf: bal.date });
  }
  const order = [...NW_BUCKETS, "Other"];
  const groups = order.map((b) => groupMap.get(b)).filter((g): g is NonNullable<typeof g> => !!g);

  // Month-over-month total, broken down by bucket (as-of each month that has
  // any snapshot) — feeds the stacked-bar history chart.
  const months = [...new Set(snaps.map((s) => s.date.slice(0, 7)))].sort();
  const series = months.map((m) => {
    let net = 0;
    const buckets: Record<string, number> = {};
    for (const [acctId, bal] of asOf(m)) {
      const a = acctById.get(acctId);
      if (!a) continue;
      const baseAmt = toBaseCached(bal.amount, bal.currency, bal.date, base);
      if (baseAmt == null) continue;
      const s = signed(a, baseAmt);
      net += s;
      const bucket = a.bucket && NW_BUCKETS.includes(a.bucket) ? a.bucket : "Other";
      buckets[bucket] = (buckets[bucket] ?? 0) + s;
    }
    return { month: m, net, buckets };
  });

  return { month, baseCurrency: base, total, groups, series };
}

// Code (the dashboard package: public/, data/, scripts) and the owner's data (vault, DB, uploads,
// books) each have their own root; lib/paths.ts works them out.
const PATHS = manaPaths();
const DASHBOARD_ROOT = PATHS.dashboard;
const PUBLIC_DIR = path.join(DASHBOARD_ROOT, "public");
// The Quran text is read on first use from the dashboard folder (code, not
// vault data), so dev and production serve the same files.
const quranText = new QuranText(path.join(DASHBOARD_ROOT, "data", "quran"));
const quran = new QuranStore(db, (n) => quranText.ayahCount(n));
const quranQcf = new QuranQcf(path.join(DASHBOARD_ROOT, "data", "quran", "qcf"));
// The private shelf sits with the data, outside git: books he owns but may not publish.
const bookShelf = new BookShelf(path.join(DASHBOARD_ROOT, "data", "books"), PATHS.privateBooks, () => OWNER_LOGIN);
const books = new BooksStore(db, bookShelf);
// Lap Book's picture books: files in the dashboard folder, the same in dev and production.
const lapShelf = new LapShelf(path.join(DASHBOARD_ROOT, "data", "lapbook"));
const VAULT_ROOT = PATHS.vault;
// The owner's app data out of the code folders before anything reads it (lib/app-data.ts): moved,
// and in production committed in the vault repo. Dev's sandbox moves too, without a commit.
moveAppData(VAULT_ROOT, { git: !DEV });
// Canvas + Notes are per-user surfaces — the building blocks of each person's
// "Mana" section. The owner's live at the vault root (canvas under
// apps/companion/canvas, notes under Notes/); every member or guest gets
// the same layout inside their own users/<slug>/ subtree, so one person's notes
// and canvas are isolated from everyone else's. These mirror the vaultRoot-
// relative paths the mentor lists in its system prompt, so the agent and the UI
// read/write the same files. (For the owner, vaultRootForUser returns the vault
// root, so these resolve to exactly the old global paths.)
function canvasRootFor(u: ManaUser): string {
  return appDataPath(vaultRootForUser(u), "canvas");
}
function notesRootFor(u: ManaUser): string {
  return path.join(vaultRootForUser(u), "Notes");
}
// Notes sidecars are dot entries, so the note list never shows them and MCP
// search_memory (which skips dot entries) never indexes them: .pins.json holds
// pinned note names, .trash/ holds deleted notes for NOTE_TRASH_DAYS.
const NOTE_TRASH_DAYS = 30;

async function readNotePins(dir: string): Promise<string[]> {
  try {
    const arr = JSON.parse(await fs.readFile(path.join(dir, ".pins.json"), "utf8"));
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : [];
  } catch { return []; }
}
async function writeNotePins(dir: string, pins: string[]): Promise<void> {
  await fs.writeFile(path.join(dir, ".pins.json"), JSON.stringify([...new Set(pins)]), "utf8");
}

/** Absolute path of a note inside dir, or null for anything but a plain .md filename. */
function noteFilePath(dir: string, name: string): string | null {
  if (!name.toLowerCase().endsWith(".md") || name.startsWith(".") || /[/\\\0]/.test(name)) return null;
  const abs = path.join(dir, name);
  return abs.startsWith(dir + path.sep) ? abs : null;
}

/** Lowercase without diacritics, Turkish-aware: "Gerçekten IŞIK" → "gercekten isik". */
function foldText(s: string): string {
  return s.toLocaleLowerCase("tr").replace(/ı/g, "i").normalize("NFD").replace(/[̀-ͯ]/g, "");
}

/** One Markdown line as plain text: no block markers, inline marks, HTML or link targets. */
function notePlainLine(line: string): string {
  return line
    .replace(/<[^>]*>/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:#{1,6}(?:\s+|$)|(?:>\s*)+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, "")
    .replace(/\\([\\`*_{}[\]()#+\-.!>|~])/g, "$1")
    .replace(/[*~`|]+|(^|\s)_+|_+(\s|$)/g, "$1$2 ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/** The note's non-empty text lines, skipping code fences, rules and table separators. */
function noteLines(md: string): string[] {
  const out: string[] = [];
  for (const raw of md.split("\n")) {
    if (/^\s*(```|~~~)/.test(raw)) continue;
    const line = notePlainLine(raw);
    if (line && !/^[-=:\s]*$/.test(line)) out.push(line);
  }
  return out;
}

/** No text and no images (an empty "# " title line counts as empty). */
function noteIsBlank(md: string): boolean {
  return noteLines(md).length === 0 && !/!\[[^\]]*\]\(|<img\b/i.test(md);
}

/** A note's title is its first line of text; the preview is the text after it. */
function noteSummary(md: string): { title: string; preview: string } {
  const lines = noteLines(md);
  return { title: (lines[0] ?? "").slice(0, 200), preview: lines.slice(1).join(" ").slice(0, 160) };
}

function noteSlug(title: string): string {
  return foldText(title).replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 60).replace(/-+$/, "") || "untitled";
}

/** First free "<slug>.md", "<slug>-2.md", … in dir. */
async function freeNoteName(dir: string, slug: string): Promise<string> {
  for (let i = 1; ; i++) {
    const name = i === 1 ? `${slug}.md` : `${slug}-${i}.md`;
    try { await fs.access(path.join(dir, name)); } catch { return name; }
  }
}

// The WhatsApp watcher's notes in the owner's Notes (lib/whatsapp-actions.ts): a new one named from its title like any
// new note, and an update appended at its end. His open tabs hear of both, and an open note reloads.
const ownerNotes = noteFiles({
  dir: () => notesRootFor(ownerUser()),
  name: (dir, title) => freeNoteName(dir, noteSlug(title)),
  written: (name) => publishLive(OWNER_LOGIN, { type: "change", scope: "notes", origin: null, file: name }),
});

// The WhatsApp watcher's folder: WA_HOME, else ~/.mana/whatsapp. Dev mode keeps its copy in the sandbox's data
// folder, so an edit there never lands in a real one.
function whatsappHome(): string {
  return DEV && !process.env.WA_HOME ? path.join(PATHS.data ?? path.dirname(VAULT_ROOT), "whatsapp") : watcherHome();
}

// Mana as his assistant in his own WhatsApp chat with it. One for the whole cockpit: it keeps the line its turns wait in.
const whatsappAssistant = createAssistant({ home: whatsappHome, vaultRoot: VAULT_ROOT, capture: (text, source) => captureTurn(VAULT_ROOT, text, source) });

/** Drop trashed notes older than NOTE_TRASH_DAYS. At most hourly per notes dir. */
const noteTrashSweptAt = new Map<string, number>();
async function sweepNoteTrash(dir: string): Promise<void> {
  const now = Date.now();
  if (now - (noteTrashSweptAt.get(dir) ?? 0) < 3_600_000) return;
  noteTrashSweptAt.set(dir, now);
  const trash = path.join(dir, ".trash");
  let names: string[];
  try { names = await fs.readdir(trash); } catch { return; }
  for (const n of names) {
    try {
      const st = await fs.stat(path.join(trash, n));
      if (now - st.mtimeMs > NOTE_TRASH_DAYS * 86_400_000) await fs.unlink(path.join(trash, n));
    } catch { /* already gone */ }
  }
}
const PORT = Number(process.env.MANA_DASHBOARD_PORT || process.env.PORT || 7317);

// Dev mode is local only, whatever MANA_DASHBOARD_HOST says.
const HOST = DEV ? "127.0.0.1" : (process.env.MANA_DASHBOARD_HOST || "127.0.0.1");

// Local whisper.cpp server (launchd: ai.mana.whisper) for voice STT.
const WHISPER_URL = process.env.MANA_WHISPER_URL || "http://127.0.0.1:8910";
// A second whisper.cpp server (launchd: ai.mana.whisper-quran) running Tarteel's
// Quran-trained model, for the Quran reader's recite to find (tools/quran/README.md).
const QURAN_WHISPER_URL = process.env.MANA_QURAN_WHISPER_URL || "http://127.0.0.1:8911";
// Local Kokoro neural-TTS server (launchd: ai.mana.kokoro, tools/kokoro/) for
// voice replies. Same contract as the retired Piper server it replaced, so the
// old env name still works as a fallback.
const TTS_URL = process.env.MANA_TTS_URL || process.env.MANA_PIPER_URL || "http://127.0.0.1:8920";
// The WhatsApp watcher (tools/whatsapp/, launchd ai.mana.whatsapp) listens on this loopback port only, its
// WA_PORT; the cockpit proxies it for the WhatsApp panel (lib/whatsapp.ts). MANA_WHATSAPP_PORT, default 8846.
const WHATSAPP_PORT = watcherPort();
// Identity. Tailscale serve injects `tailscale-user-login`. Anyone matching
// the owner file's login (lib/owner.ts) gets full mentor superpowers + full
// vault. Anyone else is a member: restricted tools, sandboxed to users/<slug>/
// inside the vault.
const OWNER_LOGIN = OWNER.login;
setWeekZone(OWNER.timeZone); // Publisher's week is the owner's week
// The owner's extensions get Core's database and helpers before the first request (lib/extensions.ts).
initExtensions({
  db, dev: DEV, vaultRoot: VAULT_ROOT, ownerLogin: OWNER_LOGIN,
  saveOwnerNote: (title, markdown) => ownerNotes.createNote(title, markdown),
  startDraftImage: (id) => { startDraftImage(ownerUser(), id); },
});

onPublishedPostsChanged(login => {
  if (login === OWNER_LOGIN && syncPublisherProgress(isoWeek())) {
    publishLive(login, { type: "change", scope: "week", origin: null });
  }
});

// Mana's own settings, apart from the Workshop's. Settings → Mana model: Claude
// only, since the character and the companion run on the Claude CLI, and the
// default is Sonnet 5.6 (the mana-self eval last passed on 5.5). Settings → Name: the
// name the Workshop uses too. Settings → Mana effort: the companion's --effort,
// none for Normal, the only level the eval passed. All are read per call, so a
// change needs no restart.
const companionModel = () => companionModelId(getSetting("cockpit.companion_model"));
const companionEffortLevel = () => companionEffortArg(getSetting("cockpit.companion_effort"));
const ownerName = () => (getSetting(`user:${OWNER_LOGIN}:display_name`) || "").trim();
// The continuous character (70_Self/): its memory of itself, opened once.
const characterReady = openManaCharacter({
  vaultRoot: VAULT_ROOT, memoryContext, embedQuery, embedPassage, runClaudeJson,
  model: companionModel,  // so its self-description is in the words of the model it talks with
});
// Files surfaced in Settings › Agents, which Mana, the companion, may also
// draft changes to (on his yes, committed like his own edits). Each entry:
//   docPath    — where it lives: relative to the user's vault root, or for a
//                tool persona (tools/...) to the code root (agentDocPlace).
//   ownerOnly  — when true, members get the entry filtered out (the
//                file simply doesn't appear in their list, and any
//                direct request 404s).
//   resettable — true for persona docs that members can revert to the
//                owner's current version. profile.md isn't resettable
//                (it's the user's identity, not a template).
// Agent Docs = how the agents behave (personas only). profile.md is memory,
// not an agent doc — it lives in the Memory tab (read + edit there).
interface AgentDocMeta {
  docPath: string;
  ownerOnly?: boolean;
  resettable?: boolean;
}
const AGENT_DOC_FILES: Record<string, AgentDocMeta> = {
  // The Workshop's one agent: every new chat runs on it, with a voice per pane.
  "house.md": { docPath: "60_Agent-System/house.md", ownerOnly: true },
  "mana.md": { docPath: "60_Agent-System/mana.md", ownerOnly: true },
  "goals-advisor.md": { docPath: "60_Agent-System/goals-advisor.md", resettable: true },
  // Tool personas live in tools/<tool>/persona.md, with the code. Owner-only
  // to edit (they are shared infra, not per-user docs).
  "grocery-keeper.md": { docPath: "tools/grocery/persona.md", ownerOnly: true },
  "office-keeper.md": { docPath: "tools/office/persona.md", ownerOnly: true },
  "circle-keeper.md": { docPath: "tools/circle/persona.md", ownerOnly: true },
  "learn-coach.md": { docPath: "tools/learn/persona.md", ownerOnly: true },
  "publisher.md": { docPath: "tools/publisher/persona.md", ownerOnly: true },
};
/** An agent doc on disk for one user: the file, the repo root its history lives in (the vault, or the code
 * for a tool persona), its path from there, and whether the cockpit may write it. A tool persona is code: with
 * code and data in one folder (production) the cockpit edits and commits it like a vault doc; with them apart,
 * it changes in the code and ships, and the cockpit only reads it. */
function agentDocPlace(meta: AgentDocMeta, userRoot: string): { abs: string; root: string; rel: string; readOnly: boolean } {
  const code = isCodePath(meta.docPath);
  const root = code ? PATHS.code : VAULT_ROOT;
  const abs = path.join(code ? PATHS.code : userRoot, meta.docPath);
  return { abs, root, rel: path.relative(root, abs), readOnly: isReadOnlyCode(abs, PATHS) };
}
const readOnlyAgentDoc = (rel: string) => `${rel} ships with Mana's code, so it changes in the code, not here.`;
// No prewarm in dev mode: it starts a claude process 2s after boot.
const companionPrewarm = devSkip("companion prewarm (claude process 2s after boot)") ? undefined : prewarmPersistentTurn;
// Mana, the companion, which talks through it. Every planner and thread call runs as the owner.
const companionReady = characterReady.then(character => openManaCompanion({
  character, vaultRoot: VAULT_ROOT, operatorName: ownerName,
  asOwner: fn => runAsUser(OWNER_LOGIN, fn),
  messageSource: manaMessageSource({ getAgentMessage, getMessages }, fn => runAsUser(OWNER_LOGIN, fn)),
  db: {
    isoWeek, activeGoals, archivedGoals, keyResults, weeklyCommitments, getCommitment, listIdeas,
    createIdea, setIdeaHidden, renameIdea, deleteIdea, reorderIdea,
    createWeeklyCommitment, patchCommitment, setCommitmentDone, carryCommitment, deleteCommitment, reorderCommitment,
    patchGoal, restoreGoalFields, destroyGoal,
    createKeyResult, renameKeyResult, setKeyResultDone, setKeyResultTargetDate, deleteKeyResult, reorderKeyResult,
    createThread, addMessage, getMessages, getSetting, setSetting,
  },
  shopping: {
    items: list => runAsUser(OWNER_LOGIN, () => listGrocery(undefined, list)),
    create: (name, list) => runAsUser(OWNER_LOGIN, () => createGroceryItem({ name, list, addedBy: OWNER_LOGIN })),
    put: row => runAsUser(OWNER_LOGIN, () => {
      const before = getGroceryItem(row.id);
      restoreGroceryItem(row);
      if (before && before.status !== "pantry" && row.status === "pantry" && before.bought_at !== row.bought_at && row.shelf_life_days == null) scheduleShelfLifeEstimate();
    }),
    remove: id => runAsUser(OWNER_LOGIN, () => { deleteGroceryItem(id); }),
    transaction: fn => runAsUser(OWNER_LOGIN, () => db.transaction(fn)()),
  },
  executeOps: body => runOpsMarker(body, "owner"),
  runPersistentTurn,
  prewarmPersistentTurn: companionPrewarm,
  model: companionModel,
  effort: companionEffortLevel,
  publish: ev => publishLive(OWNER_LOGIN, ev),
  captureAboutHim: (message, id) => void captureTurn(VAULT_ROOT, message, id).catch(() => console.error("[memory] capture queued for retry")),
  timeZone: OWNER.timeZone,
  // The owner's copies of the Settings › Agents docs it may change. A change it drafts is
  // written only on his yes and committed, so Settings › Agents history shows it.
  agentDocs: manaAgentDocs({
    files: Object.fromEntries(Object.entries(AGENT_DOC_FILES)
      .map(([name, meta]) => [name, agentDocPlace(meta, VAULT_ROOT)] as const)
      .filter(([, place]) => !place.readOnly)),
    commit: (place, message) => commitFile(place.root, place.rel, message),
  }),
  noteFiles: manaNotes(VAULT_ROOT, async (from, to) => {
    moveNoteBlog(OWNER_LOGIN, from, to);
    const dir = path.join(VAULT_ROOT, "Notes");
    const pins = await readNotePins(dir);
    if (pins.includes(from)) await writeNotePins(dir, to.startsWith(".trash/") ? pins.filter(n => n !== from) : pins.map(n => n === from ? to : n));
  }),
  // His blog, for a note he asks it to publish: the notes pane's own
  // publishNote and unpublishNote, run only when he taps the bubble's button.
  notesBlog: {
    async state(file) {
      let connected = true;
      try { await blogConfig(); } catch { connected = false; }
      const md = await fs.readFile(path.join(VAULT_ROOT, "Notes", file), "utf8");
      const b = noteBlog(OWNER_LOGIN, file, md);
      return { connected, published: !!b?.published, url: b?.url || null, changed: !b?.url || b.dirty };
    },
    publish: async file => ({ url: (await publishNote(OWNER_LOGIN, path.join(VAULT_ROOT, "Notes"), UPLOAD_DIR, file, false, true)).url || null }),
    unpublish: async file => { await unpublishNote(OWNER_LOGIN, path.join(VAULT_ROOT, "Notes"), file); },
  },
}));
// A folder that fails to open must not take the cockpit down: Node exits on an
// unhandled rejection. The routes still await it and answer 500.
void companionReady.catch(e => console.error("[character] failed to open:", e));

interface ManaUser {
  login: string;          // tailscale email, lowercased — primary key everywhere
  displayName: string;    // for UI badge
  profilePic: string | null;
  role: "owner" | "member";
  vaultSubdir: string;    // empty string for owner (whole vault), users/<slug> for members
  slug: string;           // a-z0-9 derived from login local-part
}

function slugForLogin(login: string): string {
  const local = login.split("@")[0] || login;
  return local.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "user";
}

// Member advisor toolset — same surface as the owner's, minus the actually
// dangerous "coding" tools (Bash for arbitrary execution, Grep for codebase
// crawling, MultiEdit for refactors). They can still read/edit their own
// notes via Read/Edit/Write/Glob and gather context via WebFetch/WebSearch.
const MEMBER_ALLOWED_TOOLS = "Read Edit Write Glob WebFetch WebSearch";

// The routes that run a model on the owner's subscription for whoever calls
// them. A member whose AI is off (Members page) gets 403 "ai-off" here.
const AI_ROUTES = new Set(["/api/chat", "/api/voice/session", "/api/voice/consult", "/api/tidy-text"]);

// Persona registry + role guard. Mana is owner-only — he's the
// Palace builder; members don't have one. Goals advisor is
// the default for any user. Keep this list in sync with the PersonaKey
// union in types.ts and PERSONA_DOCS in lib/mentor.ts.
const PERSONA_RULES: Record<PersonaKey, { ownerOnly: boolean }> = {
  house: { ownerOnly: false },
  mana: { ownerOnly: true },
  "goals-advisor": { ownerOnly: false },
  "grocery-keeper": { ownerOnly: false },
  "office-keeper": { ownerOnly: true },
  "finance-keeper": { ownerOnly: false },
  "circle-keeper": { ownerOnly: false },
  "learn-coach": { ownerOnly: false },
  publisher: { ownerOnly: true },
  companion: { ownerOnly: true },
};
type ResolvePersonaResult =
  | { ok: true; persona: PersonaKey }
  | { ok: false; status: number; error: string };
function resolvePersona(raw: unknown, role: ManaUser["role"]): ResolvePersonaResult {
  if (raw == null || raw === "") return { ok: true, persona: "goals-advisor" };
  if (typeof raw !== "string" || !(raw in PERSONA_RULES)) {
    return { ok: false, status: 400, error: "unknown persona" };
  }
  const persona = raw as PersonaKey;
  if (PERSONA_RULES[persona].ownerOnly && role !== "owner") {
    return { ok: false, status: 403, error: "persona is owner-only" };
  }
  return { ok: true, persona };
}

// Per-user vault root resolution + on-demand provisioning. Owner gets the
// full vault; members get a private subtree (users/<slug>/) that didn't
// exist before, seeded with a copy of goals-advisor.md so their Goals
// advisor has a starting persona to operate from.
import { mkdirSync, existsSync, copyFileSync, writeFileSync } from "node:fs";
// Which agent wrote a memory: MCP sends its client's name as writerAgent.
function writerAgent(body: Record<string, unknown>): string | undefined {
  return typeof body.writerAgent === "string" ? body.writerAgent : undefined;
}
function vaultRootForUser(user: ManaUser): string {
  if (!user.vaultSubdir) return VAULT_ROOT;
  const root = path.join(VAULT_ROOT, user.vaultSubdir);
  // Idempotent provisioning — runs every request, no-ops once everything
  // exists. Safer than the "only run on first miss" version which would
  // leave half-seeded subdirs stuck (real bug, hit by Aslı's first hit
  // when 00_Core wasn't created before identity.md was written into it).
  try {
    for (const sub of ["60_Agent-System", "10_Now", "30_Decisions", "00_Core", "Notes", APP_DATA.canvas]) {
      mkdirSync(path.join(root, sub), { recursive: true });
    }
    const ownerAdvisor = path.join(VAULT_ROOT, "60_Agent-System/goals-advisor.md");
    const memberAdvisor = path.join(root, "60_Agent-System/goals-advisor.md");
    if (existsSync(ownerAdvisor) && !existsSync(memberAdvisor)) {
      copyFileSync(ownerAdvisor, memberAdvisor);
    }
    const seed = (rel: string, body: string): void => {
      const p = path.join(root, rel);
      if (!existsSync(p)) writeFileSync(p, body);
    };
    seed("00_Core/profile.md", `# ${user.displayName} — profile\n\n## Durable\n\n_(set your north stars and durable facts here)_\n\n---\n\n## Learnings\n\n_(daily distill.ts will append dated entries below)_\n`);
    seed("10_Now/current-state.md", `# Current state\n\n_(update as needed.)_\n`);
  } catch (e) {
    console.error(`provision vault for ${user.login} failed:`, e instanceof Error ? e.message : String(e));
  }
  return root;
}

// Requests the Cloudflare door already checked (Google sign-in + member list).
// A WeakSet, not a header: nothing a client sends can put a request in it.
const viaGoogleDoor = new WeakSet<http.IncomingMessage>();

// Did this request reach us from OUTSIDE the machine/tailnet via some proxy?
// Tailscale Funnel marks its requests (Tailscale-Funnel-Request) and any
// reverse proxy (funnel, cloudflared, nginx) sets X-Forwarded-For — while
// local scripts and dev hits set neither. Tailscale serve strips inbound
// Tailscale-* headers from clients, so the funnel marker can't be spoofed
// into a bypass (spoofing it only DENIES the spoofer). MANA_PUBLIC_MODE=1
// forces the wall for every unidentified request regardless of markers.
function isPublicRequest(req: http.IncomingMessage): boolean {
  if (process.env.MANA_PUBLIC_MODE === "1") return true;
  return req.headers["tailscale-funnel-request"] != null || req.headers["x-forwarded-for"] != null;
}

// Notification kinds this user muted in Settings (default on: only an
// explicit "false" mutes). Keys: `user:<login>:notif.<kind>.enabled`.
function mutedNotificationKinds(login: string): string[] {
  const settings = allSettings();
  const prefix = `user:${login}:notif.`;
  const out: string[] = [];
  for (const [k, v] of Object.entries(settings)) {
    if (v === "false" && k.startsWith(prefix) && k.endsWith(".enabled")) {
      out.push(k.slice(prefix.length, -".enabled".length));
    }
  }
  return out;
}

function userFromRequest(req: http.IncomingMessage): ManaUser {
  const h = req.headers;
  const rawLogin = String(h["tailscale-user-login"] || "").toLowerCase().trim();
  // Fallback for local/dev hits that bypass tailscale: behave as owner.
  // The entry gate (createServer) walls unidentified PUBLIC requests before
  // route() runs, so this fallback is only reachable from the machine itself
  // or the tailnet.
  const login = rawLogin || OWNER_LOGIN;
  // A user-set name (Settings → Name) wins over the Tailscale display name.
  // Stored per-login so each member names themselves. Falls back to the
  // Tailscale name, then the login local-part. This is the single source of
  // truth for the UI badge, the sidebar label, and operator.name in chat/voice.
  const nameOverride = (getSetting(`user:${login}:display_name`) || "").trim();
  const displayName =
    nameOverride || String(h["tailscale-user-name"] || "").trim() || login.split("@")[0] || login;
  const profilePic = (h["tailscale-user-profile-pic"] as string | undefined) || null;
  const isOwner = login === OWNER_LOGIN;
  const slug = slugForLogin(login);
  return {
    login,
    displayName,
    profilePic,
    role: isOwner ? "owner" : "member",
    vaultSubdir: isOwner ? "" : `users/${slug}`,
    slug,
  };
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".glb": "model/gltf-binary",
  ".wasm": "application/wasm"
};

function send(res: http.ServerResponse, code: number, body: string | Buffer, headers: http.OutgoingHttpHeaders = {}): void {
  res.writeHead(code, headers);
  res.end(body);
}

// Content negotiation for compressed responses. Brotli beats gzip by ~20% on
// JS/JSON; every browser that talks to the cockpit (https only) accepts it.
type ContentEncoding = "br" | "gzip";
function pickEncoding(req: http.IncomingMessage | undefined): ContentEncoding | null {
  const ae = String(req?.headers["accept-encoding"] || "");
  if (/\bbr\b/.test(ae)) return "br";
  if (/\bgzip\b/.test(ae)) return "gzip";
  return null;
}
// Fast settings for per-request work (JSON, static fallback). Brotli q5 is
// close to q11's ratio at a fraction of the CPU; build-time precompression
// (client/vite.config.ts) covers the big bundle at q11.
function compressBuf(buf: Buffer, enc: ContentEncoding): Buffer {
  return enc === "br"
    ? brotliCompressSync(buf, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: buf.length } })
    : gzipSync(buf, { level: 6 });
}

// The cockpit is used from far away (~250ms RTT, ~170KB/s over Tailscale), so
// bytes on the wire are the load time. JSON above 1KB goes out compressed;
// tiny bodies aren't worth the header overhead.
//
// GET 200s also carry an ETag and no-cache, so the browser revalidates instead
// of re-downloading: the Office floor and Inbox poll every 15s, and an
// unchanged poll now costs a ~200-byte 304 rather than the whole list.
function sendJson(res: http.ServerResponse, code: number, obj: unknown): void {
  const body = Buffer.from(JSON.stringify(obj));
  const headers: http.OutgoingHttpHeaders = { "content-type": "application/json; charset=utf-8" };
  if (code === 200 && res.req?.method === "GET" && !res.hasHeader("cache-control")) {
    const etag = `W/"${createHash("sha1").update(body).digest("base64url").slice(0, 22)}"`;
    headers.etag = etag;
    headers["cache-control"] = "private, no-cache";
    headers.vary = "Accept-Encoding";
    const inm = String(res.req.headers["if-none-match"] || "");
    if (inm && inm.split(/\s*,\s*/).includes(etag)) return send(res, 304, "", headers);
  }
  const enc = body.length > 1024 ? pickEncoding(res.req) : null;
  if (!enc) return send(res, code, body, headers);
  send(res, code, compressBuf(body, enc), { ...headers, "content-encoding": enc, vary: "Accept-Encoding" });
}

async function readBody(req: http.IncomingMessage, max = 256 * 1024): Promise<Record<string, unknown>> {
  let buf = "";
  for await (const chunk of req as AsyncIterable<Buffer | string>) {
    buf += chunk.toString();
    if (buf.length > max) throw new Error("body too large");
  }
  if (!buf) return {};
  return JSON.parse(buf) as Record<string, unknown>;
}

// Collect a raw binary body (e.g. voice audio). Separate from readBody, which
// stringifies + JSON-parses. 10MB cap ≈ 5min of 16kHz mono 16-bit PCM.
async function readRawBody(req: http.IncomingMessage, max = 10 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let len = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    chunks.push(b);
    len += b.length;
    if (len > max) throw new Error(`Upload is larger than ${Math.floor(max / 1024 / 1024)} MB. Choose a smaller file.`);
  }
  return Buffer.concat(chunks);
}

// Image uploads (data URL JSON). 12MB cap covers typical photos.
// Persistent uploads land in the uploads folder (lib/paths.ts), ephemeral (pasted)
// ones in its tmp/ — the latter get deleted after the chat turn completes.
const UPLOAD_DIR = PATHS.uploads;
const UPLOAD_TMP_DIR = path.join(UPLOAD_DIR, "tmp");
// Accepted chat attachments, keyed by MIME → stored extension. Images + PDF are
// ingested by the model directly; spreadsheets (xlsx/xls/csv) are parsed to text
// server-side at chat time (see extractSpreadsheet).
const ALLOWED_ATTACH_EXT: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/heic": "heic",
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-excel": "xls",
  "text/csv": "csv",
};
// Extensions we accept when the MIME is unhelpful (e.g. xlsx pasted as
// application/octet-stream) — derived from the uploaded filename instead.
const ALLOWED_ATTACH_BY_EXT = new Set(["png", "jpg", "jpeg", "webp", "gif", "heic", "pdf", "xlsx", "xls", "csv"]);
// Image extensions we transcode to webp on upload (see handleUpload). PDFs and
// spreadsheets are excluded — they're not raster images.
const IMAGE_ATTACH_EXT = new Set(["png", "jpg", "jpeg", "webp", "gif", "heic"]);
const SPREADSHEET_EXT = new Set(["xlsx", "xls", "csv"]);
function isSpreadsheetPath(p: string): boolean {
  return SPREADSHEET_EXT.has(path.extname(p).slice(1).toLowerCase());
}
async function ensureUploadDir(ephemeral = false): Promise<string> {
  const dir = ephemeral ? UPLOAD_TMP_DIR : UPLOAD_DIR;
  try { await fs.mkdir(dir, { recursive: true, mode: 0o700 }); } catch {}
  return dir;
}
async function handleUpload(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  try {
    const body = await readBody(req, 28 * 1024 * 1024);
    const dataUrl = String(body.dataUrl || "");
    const m = dataUrl.match(/^data:([\w./+\-]+);base64,(.+)$/);
    if (!m) return sendJson(res, 400, { error: "invalid dataUrl" });
    const mimeType = m[1];
    const b64 = m[2];
    if (!mimeType || !b64) return sendJson(res, 400, { error: "invalid dataUrl" });
    let ext = ALLOWED_ATTACH_EXT[mimeType.toLowerCase()];
    if (!ext) {
      // Fall back to the filename: some apps paste xlsx as octet-stream.
      const nameExt = String(body.name || "").toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
      if (nameExt && ALLOWED_ATTACH_BY_EXT.has(nameExt)) ext = nameExt === "jpeg" ? "jpg" : nameExt;
    }
    if (!ext) return sendJson(res, 415, { error: `unsupported attachment type: ${mimeType}` });
    const ephemeral = !!body.ephemeral;
    const dir = await ensureUploadDir(ephemeral);
    const id = randomUUID();
    // Transcode images to webp before persisting: an iPhone photo drops from
    // ~3MB to ~120KB, and webp is vision-readable by every model we call. We
    // cap the longest edge at 1568px — Claude downsamples larger images to
    // roughly that anyway, so it's the storage sweet spot with no model-side
    // quality loss. PDFs/spreadsheets pass through untouched. Conversion errors
    // are reported instead of silently storing an oversized original.
    let outExt = ext;
    let outBuf: Buffer = Buffer.from(b64, "base64");
    if (IMAGE_ATTACH_EXT.has(ext)) ({ buf: outBuf, ext: outExt } = await transcodeImage(outBuf, ext));
    const filename = `${id}.${outExt}`;
    const abs = path.join(dir, filename);
    await fs.writeFile(abs, outBuf, { mode: 0o600 });
    const url = ephemeral ? `/api/uploads/tmp/${filename}` : `/api/uploads/${filename}`;
    return sendJson(res, 200, { id, path: abs, url });
  } catch (e) {
    return sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
  }
}

// All image entry points use the same strict WebP and byte-size policy.
const transcodeImage = (raw: Buffer, _ext: string) => prepareStoredImage(raw);

// ── Media library (per-user) ─────────────────────────────────────────────
// The notes image library. Files live in the shared db/uploads/ (served at
// /api/uploads/<file> like every upload); each person's library is an index at
// <user-vault>/Notes/.media.json, so nobody's library lists anyone else's
// images. Built for a far-away server: the grid shows 360px thumbnails
// (~15KB, made on first request into db/uploads/thumbs/), and images and
// thumbs are served immutable, so a library opened once before costs one
// small JSON request after that.
type MediaItem = {
  id: string; file: string; name: string; sha256: string;
  width: number; height: number; bytes: number; createdAt: number; usedAt: number;
  source?: "generated"; // made by Publisher's image generation; absent = uploaded
  credit?: PexelsCredit; // a stock photo's photographer, shown as a caption when inserted
  large?: string; // the file of a sharper copy (≤2560px), kept when it was added as a background
};
const MEDIA_THUMB_DIR = path.join(UPLOAD_DIR, "thumbs");
const MEDIA_IN_NOTE_RE = /\/api\/uploads\/([a-f0-9-]{36}\.(?:webp|png|jpe?g|gif))/gi;
const mediaLocks = new Map<string, Promise<unknown>>();
// One owner-only generation at a time. Closing the library leaves it running.
// Only the latest job is retained; a server restart clears it.
type MediaGenerationJob = {
  id: string; status: "running" | "done" | "failed";
  prompt: string; aspect: "4:5" | "1:1" | "1.91:1";
  item?: ReturnType<typeof mediaOut>; error?: string;
};
let mediaGenerationJob: MediaGenerationJob | null = null;

function mediaOut(i: MediaItem) {
  return {
    id: i.id, name: i.name, url: `/api/uploads/${i.file}`, thumb: `/api/media/thumbs/${i.id}.webp`,
    width: i.width, height: i.height, bytes: i.bytes, usedAt: i.usedAt, ...(i.source ? { source: i.source } : {}),
    ...(i.credit ? { credit: i.credit } : {}),
  };
}

/** Adds image bytes to a person's library. Same bytes as an existing item =
 *  that item, bumped to the front, nothing stored twice. Uploads are
 *  transcoded; generated images arrive already sized and encoded. */
/** A topic's reference images, from its stored value: one upload URL, or a JSON list of them. Anything else is dropped. */
function refUrls(stored: string | null | undefined): string[] {
  if (!stored) return [];
  let list: unknown = [stored];
  if (stored.trim().startsWith("[")) { try { list = JSON.parse(stored); } catch { list = []; } }
  return (Array.isArray(list) ? list : []).filter((u): u is string => typeof u === "string" && /^\/api\/uploads\/[a-f0-9-]{36}\.(webp|png|jpe?g)$/i.test(u)).slice(0, 4);
}

/** A Publisher post's image, made with the owner's ChatGPT connection in the
 * topic's style, fitted to 4:5 and kept in the media library. Runs in the
 * background; the panel polls imageJobs. False when one is already on the way. */
function startDraftImage(me: ManaUser, id: number, direction = "", style = "", ownPrompt = ""): boolean {
  const d = runAsUser(me.login, () => getPublisherDraft(id));
  if (!d || me.role !== "owner" || !imageJobs.start(id)) return false;
  void (async () => {
    try {
      const v = d.vertical_id != null ? runAsUser(me.login, () => getPublisherVertical(d.vertical_id!)) : null;
      // The topic's reference images: one upload URL (older topics) or a JSON list of them.
      const references = await Promise.all(refUrls(v?.image_ref_url).map(async (u) => {
        const m = u.match(/^\/api\/uploads\/([a-f0-9-]{36}\.(webp|png|jpe?g))$/i)!;
        const ext = m[2]!.toLowerCase();
        return { mime: ext === "webp" ? "image/webp" : ext === "png" ? "image/png" : "image/jpeg", data: await fs.readFile(path.join(UPLOAD_DIR, m[1]!)) };
      }));
      // His own prompt goes as it is, like the image library. Otherwise Mana reads the post and picks the look; the
      // topic's old style preset is no longer used (2026-12-06: the preset images were ones he always redid).
      const { png, prompt } = ownPrompt
        ? await generateImage({ post: ownPrompt, purpose: "library", aspect: "4:5" })
        : await generateImage({ post: d.body, style: style || "auto", styleLock: v?.image_dna, direction, references });
      const webp = await fitForLinkedIn(png, "4:5");
      const name = (d.body.split("\n").find((l) => l.trim()) || "Post image").trim().slice(0, 80);
      const item = await addMediaBuffer(me, webp, "webp", name, { source: "generated" });
      runAsUser(me.login, () => patchPublisherDraft(id, { image_url: `/api/uploads/${item.file}`, image_prompt: prompt || null }));
      imageJobs.done(id);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error(`[publisher] image for draft ${id} failed: ${msg}`);
      imageJobs.done(id, imageErrorText(msg));
    }
  })();
  return true;
}

/** The owner, for work chat starts on his behalf (Publisher is owner-only). */
function ownerUser(): ManaUser {
  const slug = slugForLogin(OWNER_LOGIN);
  return { login: OWNER_LOGIN, displayName: OWNER_LOGIN.split("@")[0] || OWNER_LOGIN, profilePic: null, role: "owner", vaultSubdir: "", slug };
}

/** Chat's improve-draft: the editor's Improve it pass, saved straight onto the
 * post (the open editor takes it, with Undo), then the image when the pass
 * asked for one or the post has none. Background: the research outlasts the
 * chat turn. If he edits the post meanwhile, his version stays. */
function improveDraftFromChat(login: string, id: number, note: string): void {
  const before = runAsUser(login, () => getPublisherDraft(id));
  if (!before) return;
  const tell = (title: string, body: string) => runAsUser(login, () => notify({ source: "publisher", kind: "publisher-draft", title, body, dedupKey: `publisher-improve-${id}-${Date.now()}` }));
  // Tell open tabs now (the editor shows the pass running) and when it lands.
  const announce = () => publishLive(login, { type: "change", scope: "publisher", origin: null });
  setTimeout(announce, 300);
  void (async () => {
    try {
      const fixed = await fixDraft(login, id, { note, vaultRoot: VAULT_ROOT });
      if (fixed === null) return;
      if (fixed === "busy") return tell("Already improving", "Mana is already working on this post.");
      const now = runAsUser(login, () => getPublisherDraft(id));
      if (!now) return;
      if (now.body !== before.body) return tell("Improve skipped", "You changed the post while Mana worked on it, so your version stays. Ask again to improve this one.");
      runAsUser(login, () => patchPublisherDraft(id, {
        body: fixed.body,
        hooks: fixed.hooks.length ? JSON.stringify(fixed.hooks) : null,
        questions: fixed.questions.length ? JSON.stringify(fixed.questions) : null,
        ...(now.status === "draft" || now.status === "approved" ? { pillar: fixed.format } : {}),
      }));
      if (fixed.image || !now.image_url) startDraftImage(ownerUser(), id, fixed.image);
      tell("Post improved", fixed.reply || fixed.changes.join(" ") || "Mana rewrote the post. Undo is in the editor.");
    } catch (e) {
      tell("Improve failed", `${e instanceof Error ? e.message : String(e)}\nAsk again in a minute.`);
    } finally {
      announce();
    }
  })();
}

// Notes with an article pass running, so chat can't start a second one.
const improvingNotes = new Set<string>();

/** Chat's improve-note: the article pass (article-fixer.ts) on a note, written
 * back into the note when he hasn't changed it meanwhile. The version before
 * goes to the notes Trash and the open note reloads. Images: keep leaves his
 * and adds a header when there's none; replace draws a new header and the
 * pictures the pass planned inside the article; remove leaves none.
 * Background: the research outlasts the chat turn. */
function improveNoteFromChat(login: string, name: string, steer: string, images: "keep" | "replace" | "remove" = "keep", style = "auto"): void {
  const owner = ownerUser();
  const dir = notesRootFor(owner);
  const file = noteFilePath(dir, name)!;
  // Notifications name the article, so he can see which note Mana worked on.
  let article = name.replace(/\.md$/i, "");
  const tell = (title: string, body: string) => runAsUser(login, () => notify({ source: "notes", kind: "notes", title: `${title}: ${article}`.slice(0, 120), body, action: { type: "note", file: name }, dedupKey: `notes-improve-${name}-${Date.now()}` }));
  improvingNotes.add(name);
  void (async () => {
    try {
      const before = await fs.readFile(file, "utf8");
      article = titleOf(before) || article;
      const topic = runAsUser(login, () => listPublisherVerticals()[0] ?? null);
      const voice = topic ? await voiceFor(login, topic) : { profile: null, samples: [] };
      const fixed = await fixArticle({
        markdown: before,
        note: steer,
        voice: voice.profile,
        samples: voice.profile ? [] : voice.samples,
        playbook: loadPlaybook(VAULT_ROOT, ARTICLE_PLAYBOOK_FILE),
        postRules: sectionsOf(loadPlaybook(VAULT_ROOT), ["Sentences and voice", "Never"]),
        images,
      });
      if ((await fs.readFile(file, "utf8")) !== before) return tell("Article not changed", `You edited ${name} while Mana worked on it, so your version stays. Ask again to improve it.`);
      // The old version stays recoverable from Trash.
      const trashDir = path.join(dir, ".trash");
      await fs.mkdir(trashDir, { recursive: true });
      await fs.writeFile(path.join(trashDir, await freeNoteName(trashDir, `${name.replace(/\.md$/i, "")}-before-mana`)), before);
      // Keeping his images: put back the header if the pass moved or dropped it.
      const keptHeader = images === "keep" ? headerImageOf(before) : null;
      const next = keptHeader && !fixed.markdown.includes(keptHeader) ? withHeaderImage(fixed.markdown, keptHeader) : fixed.markdown;
      await fs.writeFile(file, next.endsWith("\n") ? next : `${next}\n`);
      publishLive(login, { type: "change", scope: "notes", origin: null, file: name });
      const drawing = images === "replace" ? 1 + fixed.images.length : images === "keep" && !headerImageOf(next) ? 1 : 0;
      tell("Article improved", `${fixed.reply || fixed.changes.join(" ") || "Mana rewrote the article."}${fixed.questions.length ? `\nQuestions: ${fixed.questions.join(" · ")}` : ""}${drawing ? `\nDrawing ${drawing} image${drawing === 1 ? "" : "s"} now, about a minute each.` : ""}\nThe version before is in the notes Trash.`);
      if (!drawing) return;
      const failed: string[] = [];
      try { await noteImage(login, name, fixed.image, style); } catch (e) { failed.push(`header: ${e instanceof Error ? e.message : String(e)}`); }
      if (images === "replace") {
        for (const pic of fixed.images) {
          try { await noteImage(login, name, pic.show, style, pic.heading); } catch (e) { failed.push(`${pic.heading}: ${e instanceof Error ? e.message : String(e)}`); }
        }
      }
      if (failed.length) tell("Some images didn't come", failed.join("\n"));
    } catch (e) {
      tell("Improve failed", `${e instanceof Error ? e.message : String(e)}\nAsk again in a minute.`);
    } finally {
      improvingNotes.delete(name);
    }
  })();
}

/** The image right under an article's title and summary, as written. */
function headerImageOf(md: string): string | null {
  const paras = md.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const at = /^(_[^_]+_|\*[^*]+\*)$/.test(paras[1] ?? "") ? 2 : 1;
  const p = paras[at] ?? "";
  return /^(!\[[^\]]*\]\([^)]+\)|<img\b[^>]*>)$/.test(p) ? p : null;
}

/** `md` with `image` as its header: replacing the one there, or under the title and summary. */
function withHeaderImage(md: string, image: string): string {
  const paras = md.trim().split(/\n\s*\n/);
  const at = /^(_[^_]+_|\*[^*]+\*)$/.test((paras[1] ?? "").trim()) ? 2 : 1;
  if (headerImageOf(md)) paras[at] = image;
  else paras.splice(at, 0, image);
  return paras.join("\n\n") + "\n";
}

const IMAGE_LINE = /^\s*(!\[[^\]]*\]\([^)]+\)|<img\b[^>]*>)\s*$/;
const headingKey = (s: string) => s.replace(/^#+\s*/, "").replace(/[*_`]/g, "").replace(/[.:!?]+$/, "").trim().toLowerCase();

/** The line index of the "## " or "### " heading that matches `heading`, or -1. */
function sectionLine(lines: string[], heading: string): number {
  const want = headingKey(heading);
  const at = lines.findIndex((l) => /^#{2,3}\s/.test(l) && headingKey(l) === want);
  return at >= 0 ? at : lines.findIndex((l) => /^#{2,3}\s/.test(l) && headingKey(l).startsWith(want));
}

/** The section under `heading`, up to the next heading of any level. */
function sectionText(md: string, heading: string): string | null {
  const lines = md.split("\n");
  const at = sectionLine(lines, heading);
  if (at < 0) return null;
  const end = lines.findIndex((l, i) => i > at && /^#{1,3}\s/.test(l));
  return lines.slice(at, end < 0 ? undefined : end).join("\n");
}

/** `md` with `image` at the top of the section under `heading`, replacing the
 * image already there. Null when there's no such heading. */
function withSectionImage(md: string, heading: string, image: string): string | null {
  const lines = md.split("\n");
  const at = sectionLine(lines, heading);
  if (at < 0) return null;
  let next = at + 1;
  while (next < lines.length && !lines[next]!.trim()) next++;
  if (next < lines.length && IMAGE_LINE.test(lines[next]!)) lines.splice(at + 1, next - at, "", image);
  else lines.splice(at + 1, 0, "", image);
  return lines.join("\n");
}

/** Makes one of an article's images with the post image engine (1.91:1, like a
 * blog cover), files it in the library and puts it in the note: under the title
 * (it becomes the blog cover on publish when none is picked), or at the top of
 * the section under `heading`, drawn from that section. */
async function noteImage(login: string, name: string, direction: string, style: string, heading?: string): Promise<void> {
  const owner = ownerUser();
  const file = noteFilePath(notesRootFor(owner), name)!;
  const md = await fs.readFile(file, "utf8");
  const section = heading ? sectionText(md, heading) : null;
  if (heading && !section) throw new Error(`no section "${heading}" in the note`);
  const { png } = await generateImage({ post: (section ?? md).slice(0, 6000), purpose: "article", style, direction, aspect: "1.91:1" });
  const webp = await fitForLinkedIn(png, "1.91:1");
  const label = (heading || titleOf(md) || "Article image").replace(/[[\]]/g, "");
  const item = await addMediaBuffer(owner, webp, "webp", label, { source: "generated" });
  const tag = `![${label}](/api/uploads/${item.file})`;
  const now = await fs.readFile(file, "utf8");
  const out = heading ? withSectionImage(now, heading, tag) : withHeaderImage(now, tag);
  if (out == null) throw new Error(`no section "${heading}" in the note`);
  await fs.writeFile(file, out);
  publishLive(login, { type: "change", scope: "notes", origin: null, file: name });
}

/** The library image whose name best matches `words` (most words in common, then the latest used). */
async function findLibraryImage(u: ManaUser, words: string): Promise<string | null> {
  const want = words.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
  if (!want.length) return null;
  const items = await withMediaIndex(u, async (items) => ({ result: items }));
  let best: { item: MediaItem; score: number } | null = null;
  for (const item of items) {
    const name = item.name.toLowerCase();
    const score = want.filter((w) => name.includes(w)).length;
    if (score && (!best || score > best.score || (score === best.score && item.usedAt > best.item.usedAt))) best = { item, score };
  }
  return best ? `/api/uploads/${best.item.file}` : null;
}

function addMediaBuffer(u: ManaUser, raw: Buffer, ext: string, name: string, opts: { source?: "generated"; credit?: PexelsCredit; large?: boolean } = {}): Promise<MediaItem> {
  const sha256 = createHash("sha256").update(raw).digest("hex");
  const now = Math.floor(Date.now() / 1000);
  return withMediaIndex(u, async (items) => {
    const dup = items.find((i) => i.sha256 === sha256);
    if (dup && dup.file.endsWith(".webp") && dup.bytes <= MAX_IMAGE_BYTES) {
      dup.usedAt = now;
      if (opts.large) dup.large ??= await keepLarge(raw);
      return { items, result: dup };
    }
    const out = await transcodeImage(raw, ext);
    const id = randomUUID();
    const file = `${id}.${out.ext}`;
    await ensureUploadDir();
    await fs.writeFile(path.join(UPLOAD_DIR, file), out.buf, { mode: 0o600 });
    const large = opts.large ? await keepLarge(raw) : undefined;
    const it: MediaItem = {
      id, file, name: name || "Image", sha256, width: out.width, height: out.height,
      bytes: out.buf.length, createdAt: now, usedAt: now, ...(opts.source ? { source: opts.source } : {}),
      ...(opts.credit ? { credit: opts.credit } : {}), ...(large ? { large } : {}),
    };
    return { items: [it, ...items], result: it };
  });
}

/** Saves the sharper copy of a picture that may become a background. Undefined when the library's own is as big. */
async function keepLarge(raw: Buffer): Promise<string | undefined> {
  const buf = await prepareLargeImage(raw);
  if (!buf) return undefined;
  const file = `${randomUUID()}.webp`;
  await fs.writeFile(path.join(UPLOAD_DIR, file), buf, { mode: 0o600 });
  return file;
}

/** The sharpest bytes there are of a picture in the uploads, for a whole screen: the copy kept with it, a stock photo
 *  again from Pexels, else the file itself. */
async function sharpestCopy(u: ManaUser, file: string): Promise<Buffer> {
  const item = await withMediaIndex(u, async (items) => ({ result: items.find((i) => i.file === file) }));
  if (item?.large) { try { return await fs.readFile(path.join(UPLOAD_DIR, item.large)); } catch { /* gone: the file itself will do */ } }
  if (item?.credit) {
    try {
      const late = new Promise<never>((_, reject) => { setTimeout(() => reject(new Error("no answer in 15s")), 15_000).unref(); });
      return (await Promise.race([downloadPexels(pexelsId(item.credit), LARGE_IMAGE_SIDE), late])).bytes;
    } catch (e) { console.error("[background] the stock photo's large size didn't come, using the library's copy:", e instanceof Error ? e.message : e); }
  }
  return fs.readFile(path.join(UPLOAD_DIR, file));
}

/** First open: adopt the images this person's notes already use. */
async function backfillMedia(u: ManaUser): Promise<MediaItem[]> {
  const dir = notesRootFor(u);
  const firstTitle = new Map<string, string>();   // upload file → title of a note using it
  let names: string[] = [];
  try { names = await fs.readdir(dir); } catch {}
  for (const n of names) {
    const f = noteFilePath(dir, n);
    if (!f) continue;
    let md: string;
    try { md = await fs.readFile(f, "utf8"); } catch { continue; }
    const title = noteSummary(md).title || "Image";
    for (const m of md.matchAll(MEDIA_IN_NOTE_RE)) if (!firstTitle.has(m[1]!)) firstTitle.set(m[1]!, title);
  }
  const items: MediaItem[] = [];
  const seen = new Map<string, number>();
  for (const [file, title] of firstTitle) {
    try {
      const abs = path.join(UPLOAD_DIR, file);
      const [buf, st] = await Promise.all([fs.readFile(abs), fs.stat(abs)]);
      const { default: sharp } = await import("sharp");
      const meta = await sharp(buf).metadata();
      const n = (seen.get(title) ?? 0) + 1;
      seen.set(title, n);
      const t = Math.floor(st.mtimeMs / 1000);
      items.push({
        id: file.replace(/\.[^.]+$/, ""), file, name: n > 1 ? `${title} ${n}` : title,
        sha256: createHash("sha256").update(buf).digest("hex"),
        width: meta.width ?? 0, height: meta.height ?? 0, bytes: st.size, createdAt: t, usedAt: t,
      });
    } catch { /* referenced file is gone */ }
  }
  return items;
}

/** Read-modify-write of one person's index, one at a time: two uploads landing
 *  together must not drop each other's entry. fn returns items to write them. */
function withMediaIndex<T>(u: ManaUser, fn: (items: MediaItem[]) => Promise<{ items?: MediaItem[]; result: T }>): Promise<T> {
  const indexPath = path.join(notesRootFor(u), ".media.json");
  const run = (mediaLocks.get(indexPath) ?? Promise.resolve()).then(async () => {
    let items: MediaItem[] | null = null;
    try { items = JSON.parse(await fs.readFile(indexPath, "utf8")) as MediaItem[]; } catch { /* first use */ }
    const base = items ?? await backfillMedia(u);
    const out = await fn(base);
    const write = out.items ?? (items === null ? base : null);   // first use: save the backfill
    if (write) {
      await fs.mkdir(path.dirname(indexPath), { recursive: true });
      await fs.writeFile(indexPath, JSON.stringify(write), "utf8");
    }
    return out.result;
  });
  mediaLocks.set(indexPath, run.catch(() => {}));
  return run;
}

/** Places that still show the file, including office wall pictures. */
async function mediaUsage(u: ManaUser, file: string): Promise<string[]> {
  const dir = notesRootFor(u);
  const used: string[] = [];
  for (const [d, suffix] of [[dir, ""], [path.join(dir, ".trash"), " (in Recently deleted)"]] as const) {
    let names: string[] = [];
    try { names = await fs.readdir(d); } catch { continue; }
    for (const n of names) {
      const f = noteFilePath(d, n);
      if (!f) continue;
      try {
        const md = await fs.readFile(f, "utf8");
        if (md.includes(file)) used.push((noteSummary(md).title || "Untitled") + suffix);
      } catch { /* unreadable */ }
    }
  }
  if (u.role === "owner") {
    try {
      const plan=JSON.parse(await fs.readFile(appDataPath(VAULT_ROOT,"floorPlan"),"utf8")) as {items?:Array<{art?:{url?:string}}>};
      if(plan.items?.some(i=>i.art?.url===`/api/uploads/${file}`))used.push("The office wall");
    }catch { /* no saved wall pictures */ }
  }
  return used;
}

// Spreadsheets can't be read as binary by the model, so we flatten them to
// tab-separated text here and inline it into the user turn (works for every
// provider, not just the Read-tool path). Caps keep a huge export from blowing
// the context window — we note when rows/chars were dropped.
const SHEET_MAX_ROWS = 500;
const SHEET_MAX_COLS = 60;
const SHEET_MAX_CHARS = 60_000;
function sheetCellToStr(v: unknown): string {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.richText)) return o.richText.map((r) => String((r as { text?: unknown }).text ?? "")).join("");
    if ("text" in o) return String(o.text ?? "");
    if ("result" in o) return String(o.result ?? "");
    if ("formula" in o) return `=${String(o.formula)}`;
    if ("hyperlink" in o) return String(o.hyperlink ?? "");
  }
  return String(v);
}
async function extractSpreadsheet(absPath: string): Promise<string> {
  if (path.extname(absPath).slice(1).toLowerCase() === "csv") {
    const raw = await fs.readFile(absPath, "utf8");
    return raw.length > SHEET_MAX_CHARS ? raw.slice(0, SHEET_MAX_CHARS) + "\n… (truncated)" : raw;
  }
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(absPath);
  let out = "";
  wb.eachSheet((ws) => {
    if (out.length > SHEET_MAX_CHARS) return;
    out += `\n## Sheet: ${ws.name}\n`;
    let emitted = 0;
    ws.eachRow({ includeEmpty: false }, (row) => {
      if (emitted >= SHEET_MAX_ROWS || out.length > SHEET_MAX_CHARS) return;
      // exceljs row.values is 1-indexed (slot 0 is always empty).
      const vals = (Array.isArray(row.values) ? row.values : []).slice(1, 1 + SHEET_MAX_COLS);
      out += vals.map(sheetCellToStr).join("\t") + "\n";
      emitted++;
    });
    if (ws.rowCount > SHEET_MAX_ROWS) out += `… (${ws.rowCount - SHEET_MAX_ROWS} more rows)\n`;
  });
  return out.length > SHEET_MAX_CHARS ? out.slice(0, SHEET_MAX_CHARS) + "\n… (truncated)" : out;
}

// The owner's blog addresses for the page's security rules, read once at boot.
let BLOG_CSP = { img: "", connect: "" };
void blogOrigins().then((o) => { BLOG_CSP = { img: o.img.map((h) => ` ${h}`).join(""), connect: o.connect.map((h) => ` ${h}`).join("") }; }).catch(() => {});

async function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, urlPath: string): Promise<void> {
  // CSP: locked-down defaults for a single-user local-network surface.
  // connect-src allows /api/* (self) + the OpenAI Realtime SDP exchange.
  // media-src 'self' covers the <audio> element we attach the remote track to;
  // EveryAyah serves the Quran reader's recitations straight to the browser,
  // so no audio crosses the slow road to the server.
  // img-src includes data: + blob: so pasted-image previews (FileReader
  // dataURLs) render before the server upload completes. Pexels search uses
  // its image CDN for previews; selected photos are imported into our library.
  // 'unsafe-inline' on script-src is intentional: the cockpit's index.html
  // ships a tiny inline pre-hydration script that reads cockpit.theme from
  // localStorage and sets <html data-theme> BEFORE any bundle loads, so dark
  // mode never flashes white on refresh. Single-user local-network app, so
  // the XSS risk is bounded.
  // connect-src blob: lets three.js read textures packed inside the office's .glb models (it fetches
  // the page's own blob: URLs); nothing outside the page can create those.
  // Draco decodes local character geometry in a blob worker with WebAssembly.
  // Published articles live on the owner's blog: their images load from its storage and
  // About the owner reads the latest posts from its site (blogOrigins, from the blog settings).
  // The Quran reader fetches EveryAyah's verse files (connect-src) to play
  // them back to back without a break.
  // Books draws each chapter in a frame built from the EPUB's own files as blob:
  // URLs (frame-src), with the book's stylesheets and fonts the same way; only
  // the page itself can create blob: URLs. Without it no book opened in production.
  const csp = `default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self' blob:; frame-src 'self' blob:; font-src 'self' blob: data:; style-src 'self' 'unsafe-inline' blob:; img-src 'self' data: blob: https://images.pexels.com${BLOG_CSP.img}; connect-src 'self' blob: https://everyayah.com ${OPENAI_API_ORIGIN}${BLOG_CSP.connect}; media-src 'self' blob: https://everyayah.com;`;
  // Root → Lit cockpit (public/dist/index.html). All other paths resolve
  // directly under PUBLIC_DIR (Vite assets, image uploads, etc).
  const rel = urlPath === "/" ? "/dist/index.html" : urlPath;
  const abs = path.join(PUBLIC_DIR, rel.replace(/^\/+/, ""));
  if (!abs.startsWith(PUBLIC_DIR + path.sep)) {
    return send(res, 403, "Forbidden");
  }
  try {
    const stat = await fs.stat(abs);
    if (!stat.isFile()) return send(res, 404, "Not found");
    const ext = path.extname(abs).toLowerCase();
    // Vite content-hashes every file under /dist/assets/, so a deploy ships
    // new names and the old bytes never change: cache them forever. Everything
    // else (index.html above all) stays no-cache so a deploy is picked up on
    // the next refresh; the ETag turns that revalidation into a bodyless 304.
    const version = new URL(req.url || urlPath, "http://localhost").searchParams.get("v") || "";
    const versionedModel = rel.startsWith("/office/") && ext === ".glb" && /^[a-f0-9]{12}$/.test(version);
    const immutable = versionedModel || rel.startsWith("/dist/assets/") || /^\/office\/catalogue-[a-f0-9]{12}\.webp$/.test(rel);
    const compressible = COMPRESSIBLE_EXT.has(ext);
    const enc = compressible && stat.size > 1024 ? pickEncoding(req) : null;
    const body = enc ? await compressedStatic(abs, stat, enc) : null;
    // Validate the representation actually sent, including compressed length.
    // A previously cached empty compressed response must get a fresh body.
    const etag = `W/"${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}${body ? `-${enc}-${body.length.toString(36)}` : ""}"`;
    const headers: http.OutgoingHttpHeaders = {
      "content-type": MIME[ext] || "application/octet-stream",
      "content-security-policy": csp,
      "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
      etag,
    };
    if (compressible) headers.vary = "Accept-Encoding";
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, headers);
      return void res.end();
    }
    if (enc && body) {
      res.writeHead(200, { ...headers, "content-encoding": enc, "content-length": body.length });
      return void res.end(body);
    }
    res.writeHead(200, { ...headers, "content-length": stat.size });
    createReadStream(abs).pipe(res);
  } catch {
    send(res, 404, "Not found");
  }
}

// .glb: the office's 3D models (public/office/) compress by about half and are cached once compressed.
const COMPRESSIBLE_EXT = new Set([".html", ".css", ".js", ".mjs", ".json", ".svg", ".map", ".txt", ".glb"]);
// Compressed static bodies, keyed by file + encoding and invalidated by
// size/mtime. Prefers the .br/.gz sibling the client build writes (max
// compression, zero request-time CPU); falls back to compressing once here.
// Bounded by the size of public/ (a handful of MB), so no eviction needed.
const staticCompressed = new Map<string, { sig: string; body: Buffer }>();
async function compressedStatic(abs: string, stat: { size: number; mtimeMs: number }, enc: ContentEncoding): Promise<Buffer> {
  const key = `${enc}:${abs}`;
  const sig = `${stat.size}-${stat.mtimeMs}`;
  const hit = staticCompressed.get(key);
  if (hit && hit.sig === sig && hit.body.length > 0) return hit.body;
  let body: Buffer | null = null;
  try {
    const pre = abs + (enc === "br" ? ".br" : ".gz");
    const preStat = await fs.stat(pre);
    if (preStat.size > 0 && preStat.mtimeMs >= stat.mtimeMs) body = await fs.readFile(pre);
  } catch { /* no precompressed sibling */ }
  if (!body) body = compressBuf(await fs.readFile(abs), enc);
  staticCompressed.set(key, { sig, body });
  return body;
}

// ── voice ops dispatch ───────────────────────────────────────────────────────
// Voice agent (gpt-realtime) has direct tools for every ops verb. When it
// fires a tool call, the browser POSTs here; we map the tool name to the
// same DB operation that text-chat [[ops: ...]] markers use, so voice and
// text mutate state identically. Returns {ok, action, error?} for the
// browser to (a) refresh the right pane and (b) feed back as tool_result.

// Voice dispatch returns a runtime-faithful shape (mirrors original JS).
// Diverges from shared `VoiceOpResult` in ./types — kept local for fidelity.
type VoiceDispatchResult =
  | { ok: true; action: OpsResult; id?: number | bigint }
  | { ok: false; error: string };

function dispatchVoiceOp(name: string, args: Record<string, unknown>, addedBy?: string): VoiceDispatchResult {
  try {
    switch (name) {
      case "add_commitment": {
        if (!args?.title) return { ok: false, error: "title required" };
        const week = ((args.week as string) || isoWeek()) as IsoWeek;
        const id = createWeeklyCommitment({
          week,
          title: String(args.title).trim(),
          goalId: args.goal_id ? Number(args.goal_id) : null
        });
        if (!args.goal_id) fileUnassignedCommitment(id, String(args.title));
        return { ok: true, action: { action: "refresh", week }, id };
      }
      case "add_goal": {
        if (!args?.title) return { ok: false, error: "title required" };
        const id = createGoal({
          title: String(args.title).trim(),
          definition: String(args.title).trim(),
          northStar: (args.north_star as string) || null,
          targetDate: (args.target_date as string) || null
        });
        return { ok: true, action: { action: "refresh" }, id };
      }
      case "add_key_result": {
        if (!args?.title || !args?.goal_id) return { ok: false, error: "goal_id and title required" };
        const id = createKeyResult({ goalId: Number(args.goal_id), title: String(args.title).trim() });
        return { ok: true, action: { action: "refresh" }, id };
      }
      case "mark_commitment_done": {
        if (!args?.commitment_id) return { ok: false, error: "commitment_id required" };
        setCommitmentDone(Number(args.commitment_id), true);
        return { ok: true, action: { action: "refresh" } };
      }
      case "mark_kr_done": {
        if (!args?.kr_id) return { ok: false, error: "kr_id required" };
        setKeyResultDone(Number(args.kr_id), true);
        return { ok: true, action: { action: "refresh" } };
      }
      case "remove_commitment": {
        if (!args?.commitment_id) return { ok: false, error: "commitment_id required" };
        deleteCommitment(Number(args.commitment_id));
        return { ok: true, action: { action: "refresh" } };
      }
      case "remove_kr": {
        if (!args?.kr_id) return { ok: false, error: "kr_id required" };
        deleteKeyResult(Number(args.kr_id));
        return { ok: true, action: { action: "refresh" } };
      }
      case "rename_goal": {
        if (!args?.goal_id || !args?.title) return { ok: false, error: "goal_id and title required" };
        patchGoal(Number(args.goal_id), { title: String(args.title).trim() });
        return { ok: true, action: { action: "refresh" } };
      }
      case "rename_kr": {
        if (!args?.kr_id || !args?.title) return { ok: false, error: "kr_id and title required" };
        renameKeyResult(Number(args.kr_id), String(args.title).trim());
        return { ok: true, action: { action: "refresh" } };
      }
      case "set_kr_date": {
        if (!args?.kr_id) return { ok: false, error: "kr_id required" };
        const d = typeof args.target_date === "string" ? args.target_date.trim() : "";
        setKeyResultTargetDate(Number(args.kr_id), d || null);
        return { ok: true, action: { action: "refresh" } };
      }
      case "rename_commitment": {
        if (!args?.commitment_id || !args?.title) return { ok: false, error: "commitment_id and title required" };
        patchCommitment(Number(args.commitment_id), { title: String(args.title).trim() });
        return { ok: true, action: { action: "refresh" } };
      }
      case "carry_commitment": {
        if (!args?.commitment_id) return { ok: false, error: "commitment_id required" };
        const week = ((args.week as string) || isoWeek()) as IsoWeek;
        if (!/^\d{4}-W\d{2}$/.test(week)) return { ok: false, error: `invalid week: ${week}` };
        if (!carryCommitment(Number(args.commitment_id), week)) {
          return { ok: false, error: "The task could not move. The destination may already contain an occurrence." };
        }
        return { ok: true, action: { action: "refresh", week } };
      }
      case "set_goal_status": {
        if (!args?.goal_id || !args?.status) return { ok: false, error: "goal_id and status required" };
        patchGoal(Number(args.goal_id), { status: args.status as GoalStatus });
        return { ok: true, action: { action: "refresh" } };
      }
      case "load_week": {
        const week = args?.week as string | undefined;
        if (!week || !/^\d{4}-W\d{2}$/.test(week)) return { ok: false, error: "invalid week" };
        return { ok: true, action: { action: "load-week", week } };
      }
      // ── Grocery (shared shopping list + pantry). Voice-only mutations for
      // the grocery-keeper persona. The list is shared between users so we
      // don't user-scope reads, but we do stamp added_by so attribution
      // survives. Ids come from the GROCERY STATE block in the system prompt.
      case "add_grocery": {
        if (!args?.name) return { ok: false, error: "name required" };
        const id = createGroceryItem({
          name: String(args.name).trim(),
          quantity: typeof args.quantity === "string" && args.quantity.trim() ? args.quantity.trim() : null,
          category: typeof args.category === "string" && args.category.trim() ? args.category.trim() : null,
          addedBy: addedBy ?? OWNER_LOGIN,
        });
        scheduleGroceryEmojiFill();
        return { ok: true, action: { action: "refresh" }, id };
      }
      case "mark_bought": {
        if (!args?.id) return { ok: false, error: "id required" };
        const ok = setGroceryStatus(Number(args.id), "pantry");
        if (!ok) return { ok: false, error: `no grocery item with id ${args.id}` };
        return { ok: true, action: { action: "refresh" } };
      }
      case "mark_used": {
        if (!args?.id) return { ok: false, error: "id required" };
        const ok = setGroceryStatus(Number(args.id), "used");
        if (!ok) return { ok: false, error: `no grocery item with id ${args.id}` };
        return { ok: true, action: { action: "refresh" } };
      }
      case "remove_grocery": {
        if (!args?.id) return { ok: false, error: "id required" };
        const ok = deleteGroceryItem(Number(args.id));
        if (!ok) return { ok: false, error: `no grocery item with id ${args.id}` };
        return { ok: true, action: { action: "refresh" } };
      }
      default:
        return { ok: false, error: `unknown tool ${name}` };
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

interface RunMentorOnceArgs {
  userMessage: string;
  claudeSessionId: string;
  resumeSession: boolean;
  user: ManaUser;
}
interface RunMentorOnceResult {
  text: string;
  opsActions: OpsResult[];
  tokensIn: number | null;
  tokensOut: number | null;
  error: string | null;
}

// Run the full mentor pipeline once, return assembled text + ops actions fired.
// Non-streaming variant of handleChat — used by the voice consult endpoint
// where the realtime model wants one complete answer to read aloud.
async function runMentorOnce({ userMessage, claudeSessionId, resumeSession, user }: RunMentorOnceArgs): Promise<RunMentorOnceResult> {
  let assembled = "";
  let tokensIn: number | null = null;
  let tokensOut: number | null = null;
  let errored: string | null = null;
  const vaultRoot = vaultRootForUser(user);
  const allowedTools = user.role === "member" ? MEMBER_ALLOWED_TOOLS : undefined;
  const model = normalizeModelId(getSetting("cockpit.mentor_model"));
  for await (const ev of streamMentor({ userMessage, claudeSessionId, resumeSession, vaultRoot, allowedTools, model, operator: { name: user.displayName, isOwner: user.role === "owner" } })) {
    if (ev.type === "text") assembled += ev.text;
    else if (ev.type === "done") { tokensIn = ev.tokensIn; tokensOut = ev.tokensOut; if (!assembled && ev.result) assembled = ev.result; }
    else if (ev.type === "error") errored = ev.error;
  }
  // Extract every ops marker, execute it, strip from text in one pass.
  const opsActions: OpsResult[] = [];
  let cleaned = "";
  let lastEnd = 0;
  OPS_MARKER.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = OPS_MARKER.exec(assembled)) !== null) {
    cleaned += assembled.slice(lastEnd, m.index);
    lastEnd = OPS_MARKER.lastIndex;
    const body = m[1];
    if (body === undefined) continue;
    const result = await runOpsMarker(body, user.role);
    if (result) opsActions.push(result);
  }
  cleaned += assembled.slice(lastEnd);
  return { text: cleaned.trim(), opsActions, tokensIn, tokensOut, error: errored };
}

// Voice-mode style note, appended to the user turn on spoken surfaces (the
// legacy consult endpoint and /api/chat with voice:true). Keeps replies short:
// every extra sentence costs mentor generation time AND Kokoro synthesis time
// before the user hears anything.
const VOICE_STYLE =
  "[voice mode: this reply will be read aloud by TTS — answer in one to three short conversational sentences, plain prose only, no markdown, no lists]";

// ── voice consult handler ────────────────────────────────────────────────────
// Realtime model's `consult_mentor` tool call lands here. We run the Claude
// mentor synchronously, persist the turn into the same thread as text chat,
// execute any [[ops: ...]] markers, and return cleaned answer + ops events for
// the browser to (a) feed back to the realtime session as tool result and
// (b) refresh the right pane locally.
async function handleVoiceConsult(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  let body: Record<string, unknown>;
  try { body = await readBody(req); }
  catch (e) { return sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) }); }

  const question = String(body.question || "").trim();
  if (!question) return sendJson(res, 400, { error: "question is required" });
  const briefVoiceContext = String(body.brief_voice_context || body.briefVoiceContext || "").trim();

  // Bind to an existing thread or create a fresh voice-flagged one.
  let threadId: number | bigint | null = body.threadId ? Number(body.threadId) : null;
  let thread = threadId ? readThread(threadId) : null;
  if (!thread) {
    const created = createThread({ kind: "voice" as never });
    threadId = created.id;
    thread = readThread(threadId);
  }
  if (!thread || threadId == null) return sendJson(res, 500, { error: "thread init failed" });
  const claudeSessionId = thread.metadata.claudeSessionId || "";
  const resumeSession = mentorMessageCount(threadId) > 0;

  // Construct the message Claude sees. The voice context (if any) is appended
  // so Claude has the gist of preceding spoken turns it wouldn't otherwise know.
  const messageForClaude =
    (briefVoiceContext ? `${question}\n\n[voice context]\n${briefVoiceContext}` : question) +
    `\n\n${VOICE_STYLE}`;

  // Persist the user side first so the thread reads as a normal conversation.
  // tool_calls JSON carries the {mode: voice} marker for later filtering / UI.
  addMessage({ threadId, role: "user", content: question, toolCalls: { mode: "voice" } });

  if (!thread.title) nameNewChat(Number(threadId), question);

  const { text, opsActions, tokensIn, tokensOut, error } = await runMentorOnce({
    userMessage: messageForClaude,
    claudeSessionId,
    resumeSession,
    user: userFromRequest(req)
  });

  if (text) {
    const msgId = addMessage({
      threadId, role: "mentor", content: text,
      toolCalls: { mode: "voice" },
      tokensIn, tokensOut
    });
    logAudit({ threadId, messageId: msgId, tool: "claude_p", params: { sessionId: claudeSessionId, surface: "voice" }, succeeded: !error });
  }

  return sendJson(res, 200, { threadId, answer: text, opsActions, error });
}

// ── chat handler (SSE) ───────────────────────────────────────────────────────

// Names an unnamed chat by its topic: a stand-in from his words right away
// (bumpThread only sets a missing title), then the model's short title in the
// background. A greeting names nothing, so the chat waits for its first real
// message. The client picks the title up on its next thread-list load.
function nameNewChat(threadId: number, message: string): void {
  if (isSmallTalk(message)) return;
  const standIn = fallbackTitle(message);
  if (!standIn) return;
  bumpThread(threadId, standIn);
  const user = currentUser();
  void suggestTitle(message).then((title) => {
    if (title && title !== standIn) runAsUser(user, () => retitleThread(threadId, standIn, title));
  });
}

// In-flight chat turns, keyed by threadId, so POST /api/chat/stop can abort the
// one the user is watching. Aborting fires streamMentor's signal → kills claude.
const activeTurns = new Map<number, AbortController>();

async function handleChat(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  let body: Record<string, unknown>;
  try { body = await readBody(req); }
  catch (e) { return sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) }); }

  const message = String(body.message || "").trim();
  // Spoken surface: the voice controller streams through this same endpoint
  // (voice:true) so TTS can start on the first finished sentence instead of
  // waiting for the full reply. Tags both rows mode:voice and appends the
  // voice-style note, mirroring the legacy non-streaming consult endpoint.
  const voiceMode = body.voice === true;
  // What the user has on screen, reported by the client (active tool + sub-view).
  // Validated loosely since it comes off the wire; capped so a malformed client
  // can't bloat the prompt.
  const viewContext = (() => {
    const v = body.view;
    if (!v || typeof v !== "object") return null;
    const tool = (v as { tool?: unknown }).tool;
    const summary = (v as { summary?: unknown }).summary;
    if (typeof tool !== "string" || typeof summary !== "string" || !summary) return null;
    // The item open in that pane (Publisher: the draft in the editor).
    const item = (v as { item?: unknown }).item;
    // Notes: the open note's file name.
    const note = (v as { note?: unknown }).note;
    return {
      tool: tool.slice(0, 40), summary: summary.slice(0, 400),
      item: Number.isInteger(item) && (item as number) > 0 ? (item as number) : null,
      note: typeof note === "string" && /^[^/\\.][^/\\]{0,200}\.md$/i.test(note) ? note : null,
    };
  })();
  // Attachment shape from client: { path, url, ephemeral? } — typed loosely
  // since this comes off the wire as unknown JSON.
  type ChatAttachment = { path: string; url?: string; ephemeral?: boolean };
  const rawAttachments = Array.isArray(body.attachments) ? body.attachments : [];
  const attachments: ChatAttachment[] = rawAttachments
    .filter((a): a is ChatAttachment => !!a && typeof a === "object" && typeof (a as { path?: unknown }).path === "string");
  if (!message && !attachments.length) return sendJson(res, 400, { error: "message or attachment required" });
  // Remember the latest attached image so the circle-keeper can set it as a
  // contact photo via the set-photo op.
  const lastImage = attachments.find((a) => !isSpreadsheetPath(a.path));
  if (lastImage?.path) setCircleLastImage(lastImage.path);

  const reqUser = userFromRequest(req);
  const operator = { name: reqUser.displayName, isOwner: reqUser.role === "owner" };
  let threadId: number | bigint | null = body.threadId ? Number(body.threadId) : null;
  let thread = threadId ? readThread(threadId) : null;
  // The owner's talk with Mana is one running conversation: a message with no chat of its own goes there. fresh: he asked
  // for a separate one.
  if (!thread && operator.isOwner && body.fresh !== true && (body.persona == null || body.persona === "house")) {
    threadId = mainThread();
    thread = readThread(threadId);
  }
  if (!thread) {
    const kind = (typeof body.kind === "string" ? body.kind : "chat") as never;
    // First send into a fresh thread carries the persona client-side so a
    // mid-chat persona-rebinding isn't possible: thread persona is decided
    // at creation. resolvePersona enforces the owner-only Companion rule.
    const personaCheck = resolvePersona(body.persona, reqUser.role);
    if (!personaCheck.ok) return sendJson(res, personaCheck.status, { error: personaCheck.error });
    // New Mana chats run lean: tools on demand instead of pasted state.
    const created = createThread({ kind, persona: personaCheck.persona, tool: viewContext?.tool ?? null, lean: personaCheck.persona === "house" });
    threadId = created.id;
    thread = readThread(threadId);
  }
  if (!thread || threadId == null) return sendJson(res, 500, { error: "thread init failed" });
  const inMain = operator.isOwner && thread.metadata.main === true;
  const mentorModel = normalizeModelId(getSetting("cockpit.mentor_model"));
  const vaultRoot = vaultRootForUser(reqUser);
  // In the running conversation Claude's session belongs to this window, and what was said on WhatsApp since comes in
  // front (lib/mana-conversation.ts). GPT keeps no session: it gets the last messages, and the next Claude turn starts
  // on a new session, which gets them too.
  let turn: Turn | null = null;
  if (inMain) {
    if (providerOf(runnableChatModel(mentorModel ?? DEFAULT_MENTOR_MODEL, aiModes()) ?? DEFAULT_MENTOR_MODEL) === "anthropic") {
      turn = beginTurn("cockpit", await buildSystemPrompt(vaultRoot, "house", operator, { lean: true }));
    } else forgetSession("cockpit");
  }
  const claudeSessionId = thread.metadata.claudeSessionId || "";
  // If the thread already has at least one mentor reply, claude has the session
  // on disk — we must --resume, not --session-id (claude refuses to reuse a
  // session-id once created).
  const resumeSession = mentorMessageCount(threadId) > 0;

  // Snapshot prior turns BEFORE inserting this turn's rows. Used only by the
  // OpenAI path (the Claude path resumes its own session): the Responses API is
  // stateless, so we replay recent history each turn or GPT forgets the thread.
  // Map to the API's role names, drop empty rows (failed turns), and strip any
  // ops markers that ended up in stored content.
  // The running conversation's go without what he marked private, which he may have written on WhatsApp.
  const priorMessages = (inMain ? withoutPrivate(messagePage(Number(threadId), 2 * CARRY_EXCHANGES).messages) : getMessages(threadId))
    .filter((m) => m.role === "user" || m.role === "mentor")
    .map((m) => ({
      role: (m.role === "mentor" ? "assistant" : "user") as "user" | "assistant",
      content: withPassages((m.content || "").replace(OPS_MARKER, "").trim(), m.tool_calls),
    }))
    .filter((m) => m.content.length > 0);

  // Detect <private> tag — content wrapped in those is excluded from search index.
  const isPrivate = /<private>[\s\S]*<\/private>/i.test(message);
  // Only persist non-ephemeral attachments into message history.
  const persistedAttachments = attachments.filter((a) => !a.ephemeral);
  let toolCalls: ToolCalls | null = persistedAttachments.length
    ? { attachments: persistedAttachments.map((a): Attachment => ({ url: a.url || "" })) }
    : null;
  if (voiceMode) toolCalls = { ...(toolCalls ?? {}), mode: "voice" } as ToolCalls;
  const userMsgId = addMessage({
    threadId, role: "user", content: message, isPrivate,
    toolCalls
  });

  // Split attachments by how the model consumes them:
  // - Images/PDFs → an @path reference Claude's Read tool ingests (vision/PDF).
  // - Spreadsheets → can't be read as binary, so we extract their contents to
  //   text here and inline it; this works for the GPT path too, not just Read.
  const refAttachments = attachments.filter((a) => !isSpreadsheetPath(a.path));
  const sheetAttachments = attachments.filter((a) => isSpreadsheetPath(a.path));
  let sheetText = "";
  for (const a of sheetAttachments) {
    try {
      const text = (await extractSpreadsheet(a.path)).trim();
      if (text) sheetText += `\n\n[Spreadsheet: ${path.basename(a.path)} — tab-separated]\n${text}`;
    } catch (e) {
      sheetText += `\n\n[Spreadsheet: ${path.basename(a.path)} — could not be read: ${e instanceof Error ? e.message : String(e)}]`;
    }
  }
  const messageForClaude = [
    refAttachments.map((a) => `@${a.path}`).join("\n"),
    sheetText.trim(),
    message,
    voiceMode ? VOICE_STYLE : "",
  ].filter(Boolean).join("\n\n");
  // Tool surface per turn:
  // - Image/PDF attachments → narrow to Read (just to ingest the file) regardless of role.
  //   Spreadsheets are already inlined as text, so they don't need Read.
  // - Member without ref attachments → restricted toolset (no Bash/Grep/MultiEdit).
  // - Owner without ref attachments → undefined → mentor.ts default = full toolset.
  const allowedTools = refAttachments.length
    ? "Read"
    : (reqUser.role === "member" ? MEMBER_ALLOWED_TOOLS : "");

  // Still unnamed (new, or only greetings so far): name it by this message's topic.
  if (!thread.title) nameNewChat(Number(threadId), message);

  // SSE response headers
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    "connection": "keep-alive",
    "x-accel-buffering": "no"
  });

  // SSE writes throw EPIPE / ECONNRESET when the client refreshes mid-stream.
  // We DON'T want that to kill the for-await loop — claude keeps streaming
  // server-side, we keep appending to `assembled`, and the partial gets
  // persisted via patchMessageContent so the next page load shows it.
  let clientGone = false;
  const safeWrite = (line: string): void => {
    if (clientGone) return;
    try {
      res.write(line);
    } catch {
      clientGone = true;
    }
  };
  req.on("close", () => { clientGone = true; });

  // Emit thread id first so client can update its state if it was a new thread
  safeWrite(`event: thread\ndata: ${JSON.stringify({ threadId })}\n\n`);

  let assembled = "";
  let tokensIn: number | null = null;
  let tokensOut: number | null = null;
  let cacheRead: number | null = null;
  let cacheCreate: number | null = null;
  let contextTokens: number | null = null;
  let startTokens: number | null = null;
  let contextWindow: number | null = null;
  let markerBuf = ""; // partial-marker carry across text deltas

  // Insert an empty mentor message row up front so we can update its content
  // as deltas arrive. This way a mid-stream refresh sees the partial reply
  // instead of nothing.
  const liveMentorId = addMessage({ threadId, role: "mentor", content: "", toolCalls: voiceMode ? { mode: "voice" } : null });
  let lastFlush = 0;
  const flushPartial = (force = false): void => {
    const now = Date.now();
    if (!force && now - lastFlush < 400) return;
    lastFlush = now;
    try { patchMessageContent(liveMentorId, assembled); } catch {}
  };

  // Process a chunk of text: detect [[ops: ...]] markers, strip them, emit
  // SSE events. Markers might span across deltas, so we hold a small tail
  // buffer until we either see the closing ]] or the stream ends.
  const processText = async (chunk: string): Promise<string> => {
    let text = markerBuf + chunk;
    let out = "";
    let lastEnd = 0;
    OPS_MARKER.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = OPS_MARKER.exec(text)) !== null) {
      out += text.slice(lastEnd, m.index);
      lastEnd = OPS_MARKER.lastIndex;
      const body = m[1];
      if (body === undefined) continue;
      const result = await runOpsMarker(body, reqUser.role);
      if (result) safeWrite(`event: ops\ndata: ${JSON.stringify(result)}\n\n`);
      // The ops event alone isn't shown in the chat; say the failure out loud.
      if (result?.action === "error") safeWrite(`event: error\ndata: ${JSON.stringify({ error: result.error })}\n\n`);
    }
    const tail = text.slice(lastEnd);
    // Hold back a partial marker so it reassembles on the next delta. Two cases:
    //   1. an unclosed "[[" (opening seen, no "]]" yet)
    //   2. a lone trailing "[" — a delta boundary that split the "[[" opening in
    //      half. Without this, the first "[" flushes as visible text and the
    //      remaining "[ops:...]]" starts with a single bracket, so it never
    //      matches OPS_MARKER: the marker leaks raw into chat and never executes.
    //      This was intermittent — it only bit when a token boundary landed
    //      exactly between the two brackets — which is why add-idea/goal/task
    //      worked on some turns and silently failed on others.
    let partialStart = -1;
    const dbl = tail.lastIndexOf("[[");
    if (dbl !== -1 && !tail.slice(dbl).includes("]]")) {
      partialStart = dbl;
    } else if (tail.endsWith("[")) {
      partialStart = tail.length - 1;
    }
    if (partialStart !== -1) {
      out += tail.slice(0, partialStart);
      markerBuf = tail.slice(partialStart);
    } else {
      out += tail;
      markerBuf = "";
    }
    return out;
  };

  // Register this turn so /api/chat/stop can abort it. Replace any stale entry
  // for the thread (shouldn't happen — client serializes — but be safe).
  const turnAbort = new AbortController();
  const turnKey = Number(threadId);
  activeTurns.get(turnKey)?.abort();
  activeTurns.set(turnKey, turnAbort);

  let failed = true; // until the turn ends well
  const { persona, metadata: { lean } } = thread;
  const mentorEffort = companionEffortArg(getSetting("cockpit.mentor_effort"));
  const runTurn = () => streamMentor({ userMessage: (turn?.carried ?? "") + messageForClaude, claudeSessionId: turn?.sessionId ?? claudeSessionId, resumeSession: turn?.resume ?? resumeSession, allowedTools, vaultRoot, model: mentorModel, effort: mentorEffort, persona, operator, viewContext, priorMessages, signal: turnAbort.signal, lean: lean === true ? { login: reqUser.login } : null });
  // Claude no longer has the session this turn was to go on with, so nothing of it has run: the same turn, on a new one.
  const gone = (ev: MentorEvent): boolean => !assembled && /No conversation found/i.test((ev.type === "error" ? ev.error : ev.type === "done" ? ev.failed : "") ?? "");
  async function* events(): AsyncGenerator<MentorEvent> {
    for await (const ev of runTurn()) {
      if (turn?.resume && gone(ev)) { turn = renewSession(turn); yield* runTurn(); return; }
      yield ev;
    }
  }
  try {
    for await (const ev of events()) {
      if (ev.type === "text") {
        const cleaned = await processText(ev.text);
        if (cleaned) {
          assembled += cleaned;
          safeWrite(`event: text\ndata: ${JSON.stringify({ text: cleaned })}\n\n`);
          flushPartial();
        }
      } else if (ev.type === "done") {
        failed = !!ev.failed || turnAbort.signal.aborted;
        tokensIn = ev.tokensIn;
        tokensOut = ev.tokensOut;
        cacheRead = (ev as { cacheRead?: number | null }).cacheRead ?? null;
        cacheCreate = (ev as { cacheCreate?: number | null }).cacheCreate ?? null;
        contextTokens = ev.contextTokens ?? null;
        startTokens = ev.startTokens ?? null;
        contextWindow = ev.contextWindow ?? null;
        if (markerBuf) { assembled += markerBuf; safeWrite(`event: text\ndata: ${JSON.stringify({ text: markerBuf })}\n\n`); markerBuf = ""; }
        if (!assembled && ev.result) {
          const cleaned = await processText(ev.result);
          if (cleaned) {
            assembled = cleaned;
            safeWrite(`event: text\ndata: ${JSON.stringify({ text: cleaned })}\n\n`);
          }
        }
      } else if (ev.type === "error") {
        safeWrite(`event: error\ndata: ${JSON.stringify({ error: ev.error })}\n\n`);
      }
    }
  } catch (e) {
    safeWrite(`event: error\ndata: ${JSON.stringify({ error: e instanceof Error ? e.message : String(e) })}\n\n`);
  } finally {
    if (activeTurns.get(turnKey) === turnAbort) activeTurns.delete(turnKey);
  }

  // Finalize the mentor row with the full assembled content + tokens. If the
  // client refreshed mid-stream this is what they see on the next load.
  patchMessageContent(liveMentorId, assembled, tokensIn, tokensOut);
  if (turn) {
    try { endTurn(turn, failed ? { failed: true } : { tokens: contextTokens }); }
    catch (e) { console.error("[chat] the session wasn't noted:", e instanceof Error ? e.message : e); } // the next turn starts a new one
  }
  if (reqUser.role === "owner" && !isPrivate && assembled.trim()) {
    void captureTurn(vaultRoot, message, `cockpit:thread:${threadId}:user:${userMsgId}`).catch(() => console.error("[memory] capture queued for retry"));
  }
  logAudit({ threadId, messageId: liveMentorId, tool: "claude_p", params: { sessionId: turn?.sessionId ?? claudeSessionId }, succeeded: true });

  // Clean up ephemeral (paste) attachments — Claude read them once, done.
  for (const a of attachments) {
    if (!a.ephemeral || !a.path) continue;
    // Safety: only delete files that actually live under the tmp upload dir.
    const abs = path.resolve(a.path);
    if (!abs.startsWith(UPLOAD_TMP_DIR + path.sep)) continue;
    try { await fs.unlink(abs); } catch {}
  }

  safeWrite(`event: done\ndata: ${JSON.stringify({ threadId, tokensIn, tokensOut, cacheRead, cacheCreate, contextTokens, startTokens, contextWindow })}\n\n`);
  if (!clientGone) res.end();
}

// ── routes ───────────────────────────────────────────────────────────────────

async function route(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url || "/", `http://${req.headers.host}`);
  const p = url.pathname;
  const user = userFromRequest(req);
  const historyClient = String(req.headers["x-mana-client"] || "").slice(0, 64);
  const historyGroup = String(req.headers["x-mana-history-group"] || randomUUID()).slice(0, 64);
  const write = <T>(mutate: () => T): T => plannerHistory.record(user.login, historyClient, historyGroup, mutate);
  try {
    if (req.method === "POST" && (p === "/api/planner/undo" || p === "/api/planner/redo")) {
      if (!historyClient) return sendJson(res, 400, { error: "browser identity required" });
      try {
        const changed = plannerHistory.step(user.login, historyClient, p.endsWith("/undo") ? "undo" : "redo");
        if (changed) for (const scope of ["goals", "week", "ideas"] as const) {
          publishLive(user.login, { type: "change", scope, origin: historyClient });
        }
        return sendJson(res, 200, { changed });
      } catch (e) {
        return sendJson(res, 409, { error: e instanceof Error ? e.message : String(e) });
      }
    }
    // Who am I? Returns the cockpit user derived from tailscale identity
    // headers — used by the client to render the header badge and gate
    // owner-only surfaces.
    if (req.method === "GET" && p === "/api/me") {
      return sendJson(res, 200, {
        login: user.login,
        displayName: user.displayName,
        profilePic: user.profilePic,
        role: user.role,
        // Whether Mana's AI runs for them (Members page switch). Always true for the owner.
        ai: members.aiAllowed(user.login),
        // The owner's zone (the owner file), which every date in the cockpit is read in.
        timeZone: OWNER.timeZone,
        // Which AI accounts this Mana runs on (the owner file's ai block): the modes alone, never a key.
        // The model pickers offer only what these can run.
        aiProviders: aiModes(),
        // Only in dev mode, so the client can show its DEV marker.
        ...(DEV ? { env: "dev" } : {}),
      });
    }
    // Live change feed (SSE) for the planner. See lib/live.ts.
    if (req.method === "GET" && p === "/api/live") {
      return openLiveStream(req, res, user.login);
    }
    // An agent opens a screen in the tab he's looking at (MCP app_open).
    if (req.method === "POST" && p === "/api/live/open") {
      const ev = parseOpenEvent(await readBody(req));
      if (!ev) return sendJson(res, 400, { error: "href must be an in-app route like #/tools/quran" });
      publishLive(user.login, ev);
      return sendJson(res, 200, { ok: true });
    }
    // The chat works the screen he's looking at (MCP app_look/click/type/scroll).
    if (req.method === "POST" && p === "/api/live/ui") {
      const ui = parseUiRequest(await readBody(req, 64 * 1024));
      if (!ui) return sendJson(res, 400, { error: "action look|click|type|scroll with its fields required" });
      return sendJson(res, 200, { result: await requestUi(user.login, ui) });
    }
    if (req.method === "POST" && p === "/api/live/ui/result") {
      const body = await readBody(req, 256 * 1024);
      return sendJson(res, answerUi(user.login, body.id, body.result) ? 200 : 404, { ok: true });
    }
    // Agents announce a planner change they just made so open tabs follow it.
    if (req.method === "POST" && p === "/api/live/agent") {
      const ev = parseAgentEvent(await readBody(req));
      if (!ev) return sendJson(res, 400, { error: "view (goals|week|ideas) and note required" });
      publishLive(user.login, ev);
      return sendJson(res, 200, { ok: true });
    }
    // Threads
    if (req.method === "GET" && p === "/api/threads") {
      // Sidebar chat rows are small (no summary or metadata), so 300 stays
      // well under 50KB.
      // one: his talk with Mana is one running conversation (docs/decisions/0057-one-mana-one-conversation.md), so the
      // chat opens on it. Family members have separate chats.
      return sendJson(res, 200, { threads: listThreads(300), one: user.role === "owner" });
    }
    if (req.method === "GET" && p === "/api/threads/search") {
      const q = (url.searchParams.get("q") || "").slice(0, 200);
      return sendJson(res, 200, { threads: searchThreads(q) });
    }
    const threadMatch = p.match(/^\/api\/threads\/(\d+)$/);
    if (threadMatch && threadMatch[1] && req.method === "DELETE") {
      if (!deleteThread(Number(threadMatch[1]))) return sendJson(res, 404, { error: "thread not found" });
      return sendJson(res, 200, { ok: true });
    }
    if (threadMatch && threadMatch[1] && req.method === "PATCH") {
      const body = await readBody(req).catch(() => ({} as Record<string, unknown>));
      const title = typeof body.title === "string" ? body.title.replace(/\s+/g, " ").trim().slice(0, 120) : "";
      if (!title) return sendJson(res, 400, { error: "title required" });
      if (!renameThread(Number(threadMatch[1]), title)) return sendJson(res, 404, { error: "thread not found" });
      return sendJson(res, 200, { ok: true });
    }
    const pinMatch = p.match(/^\/api\/threads\/(\d+)\/pin$/);
    if (req.method === "POST" && pinMatch && pinMatch[1]) {
      const body = await readBody(req).catch(() => ({} as Record<string, unknown>));
      if (!setThreadPinned(Number(pinMatch[1]), body.pinned === true)) return sendJson(res, 404, { error: "thread not found" });
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "POST" && p === "/api/threads") {
      const body = await readBody(req).catch(() => ({} as Record<string, unknown>));
      const kind = (typeof body.kind === "string" ? body.kind : "chat") as never;
      const reqUser = userFromRequest(req);
      const personaCheck = resolvePersona(body.persona, reqUser.role);
      if (!personaCheck.ok) return sendJson(res, personaCheck.status, { error: personaCheck.error });
      const t = createThread({ kind, persona: personaCheck.persona, lean: personaCheck.persona === "house" });
      return sendJson(res, 200, t);
    }
    const m = p.match(/^\/api\/threads\/(\d+)\/messages$/);
    if (req.method === "GET" && m && m[1]) {
      const id = Number(m[1]);
      if (!readThread(id)) return sendJson(res, 404, { error: "thread not found" });
      const n = Number(url.searchParams.get("n"));
      if (!Number.isInteger(n) || n < 1) return sendJson(res, 200, { messages: getMessages(id), more: false });
      const before = Number(url.searchParams.get("before"));
      return sendJson(res, 200, messagePage(id, Math.min(n, 200), Number.isInteger(before) && before > 0 ? before : undefined));
    }

    // Chat
    // Stop the in-flight turn for a thread (user hit Stop). Aborts the running
    // claude child; the turn finalizes with whatever partial it had.
    if (req.method === "POST" && p === "/api/chat/stop") {
      const body = await readBody(req);
      const tid = Number(body.threadId);
      const ctrl = Number.isFinite(tid) ? activeTurns.get(tid) : undefined;
      if (ctrl) { ctrl.abort(); activeTurns.delete(tid); }
      return sendJson(res, 200, { ok: true, stopped: !!ctrl });
    }
    // Members whose AI is off keep the tools but not the model: nothing here
    // spends the owner's subscription on their behalf.
    if (req.method === "POST" && AI_ROUTES.has(p) && !members.aiAllowed(user.login)) {
      return sendJson(res, 403, { error: "ai-off", message: `AI is off for your account. Ask ${ownerName() || "the owner"} to turn it on.` });
    }
    if (req.method === "POST" && p === "/api/chat") {
      return handleChat(req, res);
    }

    // ── Image uploads ──────────────────────────────────────────────────────
    if (req.method === "POST" && p === "/api/upload") {
      return handleUpload(req, res);
    }
    const upm = p.match(/^\/api\/uploads\/(?:(tmp)\/)?([a-f0-9-]+\.(?:png|jpg|jpeg|webp|gif|heic|xlsx|xls|csv))$/i);
    if (req.method === "GET" && upm && upm[2]) {
      const dir = upm[1] === "tmp" ? UPLOAD_TMP_DIR : UPLOAD_DIR;
      const abs = path.join(dir, upm[2]);
      if (!abs.startsWith(dir + path.sep)) return send(res, 403, "Forbidden");
      try {
        const stat = await fs.stat(abs);
        if (!stat.isFile()) return send(res, 404, "Not found");
        const ext = path.extname(abs).slice(1).toLowerCase();
        const mimeMap: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", heic: "image/heic", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xls: "application/vnd.ms-excel", csv: "text/csv" };
        const mime = mimeMap[ext] || "application/octet-stream";
        // UUID filenames never change content, so the browser can keep them for
        // good: a note's images download once per device, not once an hour.
        res.writeHead(200, { "content-type": mime, "cache-control": "private, max-age=31536000, immutable" });
        createReadStream(abs).pipe(res);
      } catch {
        send(res, 404, "Not found");
      }
      return;
    }

    // ── Media library (notes images) ───────────────────────────────────────
    if (p === "/api/media" || p.startsWith("/api/media/")) {
      const me = userFromRequest(req);
      const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
      const now = () => Math.floor(Date.now() / 1000);

      if (p === "/api/media/generate") {
        const available = me.role === "owner";
        if (req.method === "GET") return sendJson(res, 200, { available, job: available ? mediaGenerationJob : null });
        if (req.method !== "POST") return sendJson(res, 405, { error: "Use GET or POST." });
        if (!available) return sendJson(res, 403, { error: "Image generation uses the owner's ChatGPT connection." });
        const body = await readBody(req);
        const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
        if (!prompt || prompt.length > 4000) return sendJson(res, 400, { error: "Describe an image in 1 to 4,000 characters." });
        const aspect = body.aspect ?? "1:1";
        if (aspect !== "4:5" && aspect !== "1:1" && aspect !== "1.91:1") return sendJson(res, 400, { error: "Choose square, portrait or landscape." });
        const large = body.large === true; // it may become the Tools background: keep a sharper copy too
        if (mediaGenerationJob?.status === "running") return sendJson(res, 409, { job: mediaGenerationJob });
        const job: MediaGenerationJob = { id: randomUUID(), status: "running", prompt, aspect };
        mediaGenerationJob = job;
        void (async () => {
          try {
            const { png } = await generateImage({ post: prompt, purpose: "library", aspect });
            // Preserve the generated composition instead of cropping for LinkedIn.
            const item = await addMediaBuffer(me, png, "png", prompt.replace(/\s+/g, " ").slice(0, 120), { source: "generated", large });
            job.item = mediaOut(item);
            job.status = "done";
          } catch (e) {
            job.error = errMsg(e);
            job.status = "failed";
          }
        })();
        return sendJson(res, 202, { job });
      }

      if (req.method === "GET" && p === "/api/media") {
        try {
          const items = await withMediaIndex(me, async (items) => ({ result: items }));
          return sendJson(res, 200, { items: [...items].sort((a, b) => b.usedAt - a.usedAt).map(mediaOut) });
        } catch (e) {
          return sendJson(res, 500, { error: errMsg(e) });
        }
      }

      // Pexels: search here, then import a pick into the library like an upload.
      if (p === "/api/media/pexels") {
        try {
          if (req.method === "GET") {
            return sendJson(res, 200, await searchPexels(url.searchParams.get("q") || "", Number(url.searchParams.get("page")) || 1));
          }
          if (req.method === "POST") {
            const body = await readBody(req);
            const { bytes, photo } = await downloadPexels(Number(body.id));
            const name = (photo.alt || `Photo by ${photo.credit.name}`).slice(0, 120);
            const item = await addMediaBuffer(me, bytes, "jpg", name, { credit: photo.credit });
            return sendJson(res, 200, { item: mediaOut(item) });
          }
        } catch (e) {
          return sendJson(res, 502, { error: errMsg(e) });
        }
      }

      // Raw image bytes (not base64 JSON: a third less to send). Same bytes as
      // an existing item = that item, bumped to the front, nothing stored twice.
      if (req.method === "POST" && p === "/api/media") {
        const type = String(req.headers["content-type"] || "").split(";")[0]!.trim().toLowerCase();
        const ext = ALLOWED_ATTACH_EXT[type];
        if (!ext || !IMAGE_ATTACH_EXT.has(ext)) return sendJson(res, 415, { error: `not an image: ${type}` });
        let raw: Buffer;
        try { raw = await readRawBody(req, 28 * 1024 * 1024); } catch (e) { return sendJson(res, 413, { error: errMsg(e) }); }
        if (!raw.length) return sendJson(res, 400, { error: "empty body" });
        let name = "";
        try { name = decodeURIComponent(String(req.headers["x-file-name"] || "")).trim().slice(0, 120); } catch { /* keep default */ }
        try {
          const item = await addMediaBuffer(me, raw, ext, name, { large: req.headers["x-keep-large"] === "1" });
          return sendJson(res, 200, { item: mediaOut(item) });
        } catch (e) {
          return sendJson(res, 500, { error: errMsg(e) });
        }
      }

      const thumbMatch = p.match(/^\/api\/media\/thumbs\/([a-f0-9-]{36})\.webp$/);
      if (req.method === "GET" && thumbMatch) {
        const id = thumbMatch[1]!;
        const thumb = path.join(MEDIA_THUMB_DIR, `${id}.webp`);
        try {
          try { await fs.access(thumb); } catch {
            const item = await withMediaIndex(me, async (items) => ({ result: items.find((i) => i.id === id) }));
            if (!item) return send(res, 404, "Not found");
            const { default: sharp } = await import("sharp");
            const buf = await sharp(path.join(UPLOAD_DIR, item.file))
              .rotate()
              .resize({ width: 360, height: 360, fit: "inside", withoutEnlargement: true })
              .webp({ quality: 70 })
              .toBuffer();
            await fs.mkdir(MEDIA_THUMB_DIR, { recursive: true, mode: 0o700 });
            await fs.writeFile(thumb, buf, { mode: 0o600 });
          }
          res.writeHead(200, { "content-type": "image/webp", "cache-control": "private, max-age=31536000, immutable" });
          createReadStream(thumb).pipe(res);
        } catch {
          send(res, 404, "Not found");
        }
        return;
      }

      const itemMatch = p.match(/^\/api\/media\/([a-f0-9-]{36})$/);
      if (req.method === "PATCH" && itemMatch) {
        const body = await readBody(req);
        try {
          const item = await withMediaIndex(me, async (items) => {
            const it = items.find((i) => i.id === itemMatch[1]);
            if (!it) return { result: null };
            if (typeof body.name === "string" && body.name.trim()) it.name = body.name.trim().slice(0, 120);
            if (body.used) it.usedAt = now();
            return { items, result: it };
          });
          return item ? sendJson(res, 200, { item: mediaOut(item) }) : sendJson(res, 404, { error: "not found" });
        } catch (e) {
          return sendJson(res, 500, { error: errMsg(e) });
        }
      }

      // Delete asks first when notes still show the image (409 + their titles);
      // ?force=1 deletes anyway, and those notes then show a broken image.
      if (req.method === "DELETE" && itemMatch) {
        const force = url.searchParams.get("force") === "1";
        try {
          const out = await withMediaIndex(me, async (items) => {
            const it = items.find((i) => i.id === itemMatch[1]);
            if (!it) return { result: { status: 404, usedIn: [] as string[] } };
            const usedIn = await mediaUsage(me, it.file);
            if (usedIn.length && !force) return { result: { status: 409, usedIn } };
            for (const file of [it.file, it.large]) if (file) await fs.unlink(path.join(UPLOAD_DIR, file)).catch(() => {});
            await fs.unlink(path.join(MEDIA_THUMB_DIR, `${it.id}.webp`)).catch(() => {});
            return { items: items.filter((i) => i !== it), result: { status: 200, usedIn } };
          });
          if (out.status === 404) return sendJson(res, 404, { error: "not found" });
          if (out.status === 409) return sendJson(res, 409, { usedIn: out.usedIn });
          return sendJson(res, 200, { ok: true });
        } catch (e) {
          return sendJson(res, 500, { error: errMsg(e) });
        }
      }
    }

    // ── Voice (OpenAI Realtime) ────────────────────────────────────────────
    // Mint a short-lived ephemeral session token the browser uses to open
    // WebRTC directly to OpenAI Realtime. The mentor system prompt + the
    // consult_mentor tool are baked in server-side so the client doesn't
    // need to know them.
    if (req.method === "POST" && p === "/api/voice/session") {
      try {
        const reqUser = userFromRequest(req);
        // Body is optional — old clients send none and get the default
        // goals-advisor session. New clients pass { persona } to bind voice
        // to the active chat thread's persona.
        const body = await readBody(req).catch(() => ({} as Record<string, unknown>));
        const personaCheck = resolvePersona(body.persona, reqUser.role);
        if (!personaCheck.ok) return sendJson(res, personaCheck.status, { error: personaCheck.error });
        const session = await mintRealtimeSession(vaultRootForUser(reqUser), personaCheck.persona, { name: reqUser.displayName, isOwner: reqUser.role === "owner" });
        return sendJson(res, 200, session);
      } catch (e) {
        // RealtimeMintHttpError carries `.status`; other errors fall through to 500.
        const status = (e && typeof e === "object" && "status" in e && typeof (e as { status: unknown }).status === "number")
          ? (e as { status: number }).status
          : 500;
        return sendJson(res, status, { error: e instanceof Error ? e.message : String(e) });
      }
    }
    // Speech-to-text. The browser POSTs one VAD-segmented utterance as raw WAV
    // (16kHz mono); we relay it to the local whisper.cpp server and return the
    // transcript. Fully on-box — replaces OpenAI Realtime STT, which the free
    // ChatGPT-OAuth token can no longer reach (realtime now needs a platform key).
    if (req.method === "POST" && p === "/api/voice/stt") {
      try {
        const audio = await readRawBody(req);
        if (audio.length < 1024) return sendJson(res, 400, { error: "empty audio" });
        const fd = new FormData();
        fd.append("file", new Blob([audio], { type: "audio/wav" }), "utterance.wav");
        fd.append("response_format", "json");
        // He only speaks English to it (2026-10-22). Skipping language detection is faster and
        // stops Turkish names from flipping the whole take into another language.
        fd.append("language", "en");
        // A short take gets a window its own length, not whisper's 30 s: about 3x faster.
        const audioCtx = whisperAudioCtx(audio);
        if (audioCtx) fd.append("audio_ctx", String(audioCtx));
        const wr = await fetch(`${WHISPER_URL}/inference`, { method: "POST", body: fd });
        if (!wr.ok) {
          const msg = await wr.text().catch(() => "");
          console.error(`[voice] whisper ${wr.status}: ${msg.slice(0, 200)}`);
          return sendJson(res, 502, { error: `whisper STT failed: HTTP ${wr.status}` });
        }
        const data = await wr.json().catch(() => ({})) as { text?: string };
        return sendJson(res, 200, { text: (data.text || "").trim() });
      } catch (e) {
        return sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
    }
    // Text-to-speech. Relays reply text to the local Kokoro server and streams
    // back a natural-voice WAV the browser plays. On-box; replaces the robotic
    // browser speechSynthesis voice.
    if (req.method === "POST" && p === "/api/voice/tts") {
      try {
        const body = await readBody(req);
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text) return sendJson(res, 400, { error: "no text" });
        const pr = await fetch(`${TTS_URL}/`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text }),
        });
        if (!pr.ok) {
          const msg = await pr.text().catch(() => "");
          console.error(`[voice] piper ${pr.status}: ${msg.slice(0, 200)}`);
          return sendJson(res, 502, { error: `TTS failed: HTTP ${pr.status}` });
        }
        const wav = Buffer.from(await pr.arrayBuffer());
        res.writeHead(200, { "content-type": "audio/wav", "content-length": String(wav.length) });
        res.end(wav);
        return;
      } catch (e) {
        return sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
    }
    // Voice agent tool calls land here. Body: { name, arguments }.
    if (req.method === "POST" && p === "/api/voice/op") {
      try {
        const body = await readBody(req);
        const name = String(body.name || "");
        const args = (body.arguments && typeof body.arguments === "object" ? body.arguments : {}) as Record<string, unknown>;
        const reqUser = userFromRequest(req);
        const result = dispatchVoiceOp(name, args, reqUser.login);
        return sendJson(res, 200, result);
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }
    // Voice transcript persistence: { threadId, role, content }.
    // The voice agent transcribes both sides via the realtime audio path;
    // the browser POSTs the finalized turns here so they land in the same
    // threads/messages tables as text chat (tagged mode:voice).
    if (req.method === "POST" && p === "/api/voice/transcript") {
      try {
        const body = await readBody(req);
        let threadId: number | bigint | null = body.threadId ? Number(body.threadId) : null;
        let thread = threadId ? readThread(threadId) : null;
        if (!thread) {
          const created = createThread({ kind: "voice" as never });
          threadId = created.id;
          thread = readThread(threadId);
        }
        if (!thread || threadId == null) return sendJson(res, 500, { error: "thread init failed" });
        const role = body.role === "mentor" ? "mentor" : "user";
        const content = String(body.content || "").trim();
        if (!content) return sendJson(res, 400, { error: "content required" });
        addMessage({ threadId, role, content, toolCalls: { mode: "voice" } });
        if (role === "user" && !thread.title) {
          const t = content.replace(/\s+/g, " ").slice(0, 60);
          if (t) bumpThread(threadId, t);
        }
        return sendJson(res, 200, { threadId });
      } catch (e) {
        return sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) });
      }
    }
    // Legacy: consult endpoint kept until voice.js is verified on direct-ops.
    if (req.method === "POST" && p === "/api/voice/consult") {
      return handleVoiceConsult(req, res);
    }

    // Vault root for client display
    if (req.method === "GET" && p === "/api/state") {
      return sendJson(res, 200, { vaultRoot: VAULT_ROOT, today: new Date().toISOString().slice(0, 10) });
    }

    // ── Agent .md files (settings panel) ────────────────────────────────────
    // AGENT_DOC_FILES (above companionReady) lists them.
    // Per-user: owner sees vault root, members see users/<slug>/.
    const me = userFromRequest(req);
    const agentDocsRoot = vaultRootForUser(me);
    // Resolve a filename to its place on disk *for the current user*.
    // Returns null when the file is owner-only and the caller isn't the owner;
    // that auto-locks members out of every /api/agents/* endpoint for that
    // file (list, GET, PUT, history, at, restore, reset) via one check.
    const resolveAgentDoc = (fname: string) => {
      const meta = AGENT_DOC_FILES[fname];
      if (!meta) return null;
      if (meta.ownerOnly && me.role !== "owner") return null;
      return agentDocPlace(meta, agentDocsRoot);
    };
    if (req.method === "GET" && p === "/api/agents") {
      const files: Array<{ name: string; sizeBytes: number; modifiedAt: number; missing?: boolean; resettable?: boolean; readOnly?: boolean }> = [];
      for (const [name, meta] of Object.entries(AGENT_DOC_FILES)) {
        const place = resolveAgentDoc(name);
        if (!place) continue;
        const { abs, readOnly } = place;
        // Resettable only makes sense for members — owners ARE the default,
        // so the server tells the client to hide the button for them.
        const resettable = !!meta.resettable && me.role !== "owner";
        try {
          const st = await fs.stat(abs);
          files.push({ name, sizeBytes: st.size, modifiedAt: Math.floor(st.mtimeMs / 1000), resettable, ...(readOnly ? { readOnly } : {}) });
        } catch {
          // File doesn't exist yet (e.g. profile.md before first distillation).
          // Surface it anyway as missing=true so the UI can offer "create" UX.
          files.push({ name, sizeBytes: 0, modifiedAt: 0, missing: true, resettable, ...(readOnly ? { readOnly } : {}) });
        }
      }
      return sendJson(res, 200, { files });
    }
    const agentFile = p.match(/^\/api\/agents\/([a-z0-9][a-z0-9-]*\.md)$/i);
    if (agentFile && agentFile[1] && (req.method === "GET" || req.method === "PUT")) {
      const fname = agentFile[1];
      const place = resolveAgentDoc(fname);
      if (!place) return sendJson(res, 404, { error: "unknown agent doc" });
      const { abs, root, rel } = place;
      if (req.method === "GET") {
        try {
          const content = await fs.readFile(abs, "utf8");
          return sendJson(res, 200, { name: fname, content });
        } catch (e) {
          return sendJson(res, 404, { error: e instanceof Error ? e.message : String(e) });
        }
      }
      // PUT — write back. Max 256KB per file (mentor docs are 5-20KB normally).
      if (place.readOnly) return sendJson(res, 409, { error: readOnlyAgentDoc(rel) });
      try {
        const body = await readBody(req);
        const content = String(body.content ?? "");
        if (content.length > 256 * 1024) return sendJson(res, 413, { error: "file too large (>256KB)" });
        await fs.writeFile(abs, content, "utf8");
        // Auto-commit the change so the version history endpoint can show it.
        // Silent on git failures — the file is saved regardless.
        const sha = await commitFile(root, rel, `cockpit: edit ${rel}`);
        return sendJson(res, 200, { ok: true, bytes: content.length, sha });
      } catch (e) {
        return sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
    }

    // History list for an agent doc: last 30 commits touching this file.
    const agentHist = p.match(/^\/api\/agents\/([a-z0-9][a-z0-9-]*\.md)\/history$/i);
    if (agentHist && agentHist[1] && req.method === "GET") {
      const place = resolveAgentDoc(agentHist[1]);
      if (!place) return sendJson(res, 404, { error: "unknown agent doc" });
      const hist = await fileHistory(place.root, place.rel, 30);
      return sendJson(res, 200, { history: hist });
    }

    // File content at a specific sha.
    const agentAt = p.match(/^\/api\/agents\/([a-z0-9][a-z0-9-]*\.md)\/at\/([a-f0-9]{7,40})$/i);
    if (agentAt && agentAt[1] && agentAt[2] && req.method === "GET") {
      const place = resolveAgentDoc(agentAt[1]);
      if (!place) return sendJson(res, 404, { error: "unknown agent doc" });
      const content = await fileAt(place.root, place.rel, agentAt[2]);
      if (content == null) return sendJson(res, 404, { error: "version not found" });
      return sendJson(res, 200, { name: agentAt[1], sha: agentAt[2], content });
    }

    // Restore a past version: write that version's content + auto-commit.
    const agentRestore = p.match(/^\/api\/agents\/([a-z0-9][a-z0-9-]*\.md)\/restore$/i);
    if (agentRestore && agentRestore[1] && req.method === "POST") {
      const fname = agentRestore[1];
      const place = resolveAgentDoc(fname);
      if (!place) return sendJson(res, 404, { error: "unknown agent doc" });
      const { abs, root, rel } = place;
      if (place.readOnly) return sendJson(res, 409, { error: readOnlyAgentDoc(rel) });
      try {
        const body = await readBody(req);
        const sha = String(body.sha || "");
        if (!/^[a-f0-9]{7,40}$/i.test(sha)) return sendJson(res, 400, { error: "invalid sha" });
        const content = await fileAt(root, rel, sha);
        if (content == null) return sendJson(res, 404, { error: "version not found" });
        await fs.writeFile(abs, content, "utf8");
        const newSha = await commitFile(root, rel, `cockpit: restore ${rel} to ${sha.slice(0, 7)}`);
        return sendJson(res, 200, { ok: true, sha: newSha, restoredFrom: sha });
      } catch (e) {
        return sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
    }

    // Reset a member's persona doc to the owner's current version. The
    // owner's copy at VAULT_ROOT/<docPath> is the canonical default;
    // copying it over the member's file gives them a clean slate. Owner
    // can't reset themselves — they ARE the default.
    const agentReset = p.match(/^\/api\/agents\/([a-z0-9][a-z0-9-]*\.md)\/reset$/i);
    if (agentReset && agentReset[1] && req.method === "POST") {
      const fname = agentReset[1];
      const meta = AGENT_DOC_FILES[fname];
      if (!meta) return sendJson(res, 404, { error: "unknown agent doc" });
      if (!meta.resettable) return sendJson(res, 400, { error: "not resettable" });
      if (me.role === "owner") return sendJson(res, 400, { error: "owner is the default — nothing to reset to" });
      if (meta.ownerOnly) return sendJson(res, 403, { error: "owner only" });
      const src = agentDocPlace(meta, VAULT_ROOT).abs;
      const dst = agentDocPlace(meta, agentDocsRoot).abs;
      try {
        await fs.copyFile(src, dst);
        const rel = path.relative(VAULT_ROOT, dst);
        const sha = await commitFile(VAULT_ROOT, rel, `cockpit: reset ${rel} to owner default`);
        const st = await fs.stat(dst);
        return sendJson(res, 200, { ok: true, sha, sizeBytes: st.size, modifiedAt: Math.floor(st.mtimeMs / 1000) });
      } catch (e) {
        return sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
    }

    // ── Canvas (per-user) ──────────────────────────────────────────────────
    // Lists / reads the HTML ideation docs in <user-vault>/apps/companion/
    // canvas/. Each person (owner, member, guest) reads/writes their own canvas
    // inside their vault subtree — the right pane's "Mana" section.
    const canvasList = req.method === "GET" && p === "/api/canvas/files";
    const canvasFile = req.method === "GET" ? p.match(/^\/api\/canvas\/files\/([a-z0-9][a-z0-9-]*\.html)$/i) : null;
    if (canvasList || canvasFile) {
      const me = userFromRequest(req);
      // mkdir on first hit so an empty canvas folder doesn't 500 the listing.
      try { await fs.mkdir(canvasRootFor(me), { recursive: true }); } catch {}
      if (canvasList) {
        try {
          const entries = await fs.readdir(canvasRootFor(me), { withFileTypes: true });
          const files: Array<{ name: string; sizeBytes: number; modifiedAt: number }> = [];
          for (const ent of entries) {
            if (!ent.isFile() || !ent.name.toLowerCase().endsWith(".html")) continue;
            try {
              const st = await fs.stat(path.join(canvasRootFor(me), ent.name));
              files.push({ name: ent.name, sizeBytes: st.size, modifiedAt: Math.floor(st.mtimeMs / 1000) });
            } catch { /* skip unreadable */ }
          }
          files.sort((a, b) => b.modifiedAt - a.modifiedAt);
          return sendJson(res, 200, { files });
        } catch (e) {
          return sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
        }
      }
      // Single-file fetch. Filename regex above already constrains the shape;
      // path.join + a containment check defend against any creative payload.
      const fname = canvasFile?.[1];
      if (!fname) return sendJson(res, 400, { error: "invalid path" });
      const abs = path.join(canvasRootFor(me), fname);
      if (!abs.startsWith(canvasRootFor(me) + path.sep)) return sendJson(res, 400, { error: "invalid path" });
      try {
        const [content, st] = await Promise.all([fs.readFile(abs, "utf8"), fs.stat(abs)]);
        return sendJson(res, 200, { name: fname, content, modifiedAt: Math.floor(st.mtimeMs / 1000) });
      } catch (e) {
        return sendJson(res, 404, { error: e instanceof Error ? e.message : String(e) });
      }
    }

    // Save a canvas page from the browser (inline edit → disk). The human edits
    // text in place; the agent edits the same .html with its Edit tool.
    const canvasSave = req.method === "PUT" &&
      p.match(/^\/api\/canvas\/files\/([a-z0-9][a-z0-9-]*\.html)$/i);
    if (canvasSave) {
      const me = userFromRequest(req);
      try { await fs.mkdir(canvasRootFor(me), { recursive: true }); } catch {}
      const fname = canvasSave[1]!;
      const abs = path.join(canvasRootFor(me), fname);
      if (!abs.startsWith(canvasRootFor(me) + path.sep)) return sendJson(res, 400, { error: "invalid path" });
      const body = await readBody(req);
      const content = typeof body.content === "string" ? body.content : null;
      if (content == null) return sendJson(res, 400, { error: "missing content" });
      try {
        await fs.writeFile(abs, content, "utf8");
        const st = await fs.stat(abs);
        return sendJson(res, 200, { name: fname, modifiedAt: Math.floor(st.mtimeMs / 1000) });
      } catch (e) {
        return sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
    }

    // Delete a canvas page.
    const canvasDelete = req.method === "DELETE" &&
      p.match(/^\/api\/canvas\/files\/([a-z0-9][a-z0-9-]*\.html)$/i);
    if (canvasDelete) {
      const me = userFromRequest(req);
      const fname = canvasDelete[1]!;
      const abs = path.join(canvasRootFor(me), fname);
      if (!abs.startsWith(canvasRootFor(me) + path.sep)) return sendJson(res, 400, { error: "invalid path" });
      try {
        await fs.unlink(abs);
        return sendJson(res, 200, { ok: true });
      } catch (e) {
        return sendJson(res, 404, { error: e instanceof Error ? e.message : String(e) });
      }
    }

    // ── Notes (per-user) ───────────────────────────────────────────────────
    // Markdown notes at <user-vault>/Notes/*.md, edited WYSIWYG in the cockpit's
    // right pane and with Read/Edit by the agent. Each person gets their own,
    // inside their vault subtree. The server owns titles and filenames: the
    // title is the first line of text, the filename is its slug, set on create
    // and again by /retitle when the cockpit leaves a note (never per keystroke,
    // so the name the agent holds stays stable while you type). Delete moves a
    // note to .trash/ for NOTE_TRASH_DAYS; an empty note is just removed.
    if (p.startsWith("/api/notes/")) {
      const me = userFromRequest(req);
      const dir = notesRootFor(me);
      const trashDir = path.join(dir, ".trash");
      try { await fs.mkdir(dir, { recursive: true }); } catch {}
      const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
      const fileMatch = p.match(/^\/api\/notes\/files\/([^/]+)$/);
      let fname: string | null = null;
      if (fileMatch) { try { fname = decodeURIComponent(fileMatch[1]!); } catch { /* malformed */ } }
      const abs = fname ? noteFilePath(dir, fname) : null;
      if (fileMatch && !abs) return sendJson(res, 400, { error: "invalid path" });
      const mtimeOf = async (f: string) => Math.floor((await fs.stat(f)).mtimeMs / 1000);
      // A note's version is a hash of its text. The editor sends back the
      // version its text started from, so a save made on an older copy (opened
      // from the device's saved copy while an agent changed the note) is
      // refused instead of overwriting the newer text.
      const versionOf = (content: string) => createHash("sha256").update(content).digest("base64url").slice(0, 16);

      if (p.startsWith("/api/notes/blog/")) {
        if (p === "/api/notes/blog/status" && req.method === "GET") {
          let connected = false;
          if (me.role === "owner") { try { await blogConfig(); connected = true; } catch {} }
          return sendJson(res, 200, { enabled: me.role === "owner", connected, lastSync: blogSyncTime(me.login) });
        }
        if (me.role !== "owner") return sendJson(res, 403, { error: "Blog publishing is only available to the owner." });
        try {
          if (p === "/api/notes/blog/tags" && req.method === "GET") return sendJson(res, 200, { tags: blogTags(me.login) });
          const body = await readBody(req);
          if (p === "/api/notes/blog/sync" && req.method === "POST") return sendJson(res, 200, await syncBlog(me.login, dir, UPLOAD_DIR, typeof body.activeName === "string" ? body.activeName : undefined));
          if (p === "/api/notes/blog/rename-tag" && req.method === "POST") return sendJson(res, 200, await renameBlogTag(me.login, dir, String(body.from || ""), String(body.to || "")));
          const name = String(body.name || "");
          if (!noteFilePath(dir, name)) return sendJson(res, 400, { error: "Choose a saved note first." });
          if (p === "/api/notes/blog/publish" && req.method === "POST") return sendJson(res, 200, { blog: await publishNote(me.login, dir, UPLOAD_DIR, name, body.force === true, body.published !== false) });
          if (p === "/api/notes/blog/unpublish" && req.method === "POST") return sendJson(res, 200, { blog: await unpublishNote(me.login, dir, name) });
          if (p === "/api/notes/blog/pull" && req.method === "POST") return sendJson(res, 200, { blog: await pullBlogArticle(me.login, dir, UPLOAD_DIR, name) });
          if (p === "/api/notes/blog/featured-image" && req.method === "PATCH") return sendJson(res, 200, { blog: await setNoteFeaturedImage(me.login, dir, name, body.source) });
          if (p === "/api/notes/blog/tags" && req.method === "PATCH") return sendJson(res, 200, { blog: await setNoteTags(me.login, dir, name, body.categories) });
          if (p === "/api/notes/blog/delete" && req.method === "POST" && body.confirm === true) {
            await deleteBlogArticle(me.login, name);
            return sendJson(res, 200, { ok: true });
          }
          return sendJson(res, 404, { error: "Unknown blog action." });
        } catch (e) { return sendJson(res, 400, { error: errMsg(e) }); }
      }

      // List: title + preview so the sidebar never shows raw filenames. Pinned
      // first in their hand-set order, then most recently edited. sendJson's
      // ETag makes the 4s poll a 304.
      if (req.method === "GET" && p === "/api/notes/files") {
        try {
          void sweepNoteTrash(dir);
          const pinPos = new Map((await readNotePins(dir)).map((n, i) => [n, i]));
          const entries = await fs.readdir(dir, { withFileTypes: true });
          const files = (await Promise.all(entries
            .filter((ent) => ent.isFile() && noteFilePath(dir, ent.name))
            .map(async (ent) => {
              try {
                const f = path.join(dir, ent.name);
                const [content, st] = await Promise.all([fs.readFile(f, "utf8"), fs.stat(f)]);
                return { name: ent.name, ...noteSummary(content), version: versionOf(content), blog: noteBlog(me.login, ent.name, content), pinned: pinPos.has(ent.name), sizeBytes: st.size, modifiedAt: Math.floor(st.mtimeMs / 1000) };
              } catch { return null; }
            })))
            .filter((f) => f !== null);
          files.sort((a, b) => (a.pinned && b.pinned ? pinPos.get(a.name)! - pinPos.get(b.name)!
            : a.pinned === b.pinned ? b.modifiedAt - a.modifiedAt : a.pinned ? -1 : 1));
          let trashCount = 0;
          try { trashCount = (await fs.readdir(trashDir)).filter((n) => n.endsWith(".md")).length; } catch {}
          return sendJson(res, 200, { files, trashCount });
        } catch (e) {
          return sendJson(res, 500, { error: errMsg(e) });
        }
      }

      if (req.method === "GET" && abs) {
        try {
          const content = await fs.readFile(abs, "utf8");
          return sendJson(res, 200, { name: fname, content, version: versionOf(content), blog: noteBlog(me.login, fname!, content), modifiedAt: await mtimeOf(abs) });
        } catch (e) {
          return sendJson(res, 404, { error: errMsg(e) });
        }
      }

      // Create: the server names the file from the first line. "wx" means a
      // name taken between the free-name check and the write moves on, never clobbers.
      if (req.method === "POST" && p === "/api/notes/files") {
        const body = await readBody(req);
        const content = typeof body.content === "string" ? body.content : null;
        if (content == null) return sendJson(res, 400, { error: "missing content" });
        try {
          for (let attempt = 0; ; attempt++) {
            const name = await freeNoteName(dir, noteSlug(noteSummary(content).title));
            try {
              await fs.writeFile(path.join(dir, name), content, { encoding: "utf8", flag: "wx" });
              return sendJson(res, 200, { name, version: versionOf(content), modifiedAt: await mtimeOf(path.join(dir, name)) });
            } catch (e) {
              if ((e as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= 5) throw e;
            }
          }
        } catch (e) {
          return sendJson(res, 500, { error: errMsg(e) });
        }
      }

      if (req.method === "PUT" && abs) {
        const body = await readBody(req);
        const content = typeof body.content === "string" ? body.content : null;
        if (content == null) return sendJson(res, 400, { error: "missing content" });
        try {
          if (typeof body.baseVersion === "string") {
            let current: string | null = null;
            try { current = await fs.readFile(abs, "utf8"); } catch { /* gone: the save recreates it */ }
            if (current != null && current !== content && versionOf(current) !== body.baseVersion) {
              return sendJson(res, 409, { error: "This note changed elsewhere.", content: current, version: versionOf(current), modifiedAt: await mtimeOf(abs) });
            }
          }
          await fs.writeFile(abs, content, "utf8");
          if (fname) noteSaved(fname, content, me);
          return sendJson(res, 200, { name: fname, version: versionOf(content), modifiedAt: await mtimeOf(abs) });
        } catch (e) {
          return sendJson(res, 500, { error: errMsg(e) });
        }
      }

      if (req.method === "DELETE" && abs && fname) {
        try {
          if (isAboutNote(me.login, fname)) return sendJson(res, 409, { error: "This note is your website's About page, so it can't be deleted." });
          const content = await fs.readFile(abs, "utf8");
          // ifEmpty: the cockpit's cleanup of a note left blank. Never touch one with text.
          if (url.searchParams.get("ifEmpty") === "1" && !noteIsBlank(content)) return sendJson(res, 200, { kept: true });
          const pins = await readNotePins(dir);
          if (pins.includes(fname)) await writeNotePins(dir, pins.filter((n) => n !== fname));
          if (noteIsBlank(content)) {
            await fs.unlink(abs);
            moveNoteBlog(me.login, fname, `.deleted/${randomUUID()}`);
            return sendJson(res, 200, { deleted: true });
          }
          await fs.mkdir(trashDir, { recursive: true });
          const trashed = await freeNoteName(trashDir, fname.replace(/\.md$/i, ""));
          await fs.rename(abs, path.join(trashDir, trashed));
          moveNoteBlog(me.login, fname, `.trash/${trashed}`);
          const now = new Date();
          await fs.utimes(path.join(trashDir, trashed), now, now);   // trash age counts from deletion
          return sendJson(res, 200, { trashed });
        } catch (e) {
          return sendJson(res, 404, { error: errMsg(e) });
        }
      }

      // Rename a note to its title's slug. No-op when the name already fits
      // (including a "-2" style dedupe of the same slug). rename keeps the mtime,
      // so retitling never bumps a note up the list.
      if (req.method === "POST" && p === "/api/notes/retitle") {
        const body = await readBody(req);
        const name = typeof body.name === "string" ? body.name : "";
        const from = noteFilePath(dir, name);
        if (!from) return sendJson(res, 400, { error: "invalid name" });
        try {
          const slug = noteSlug(noteSummary(await fs.readFile(from, "utf8")).title);
          const base = name.replace(/\.md$/i, "").toLowerCase();
          if (base === slug || new RegExp(`^${slug}-\\d+$`).test(base)) return sendJson(res, 200, { name });
          const target = await freeNoteName(dir, slug);
          await fs.rename(from, path.join(dir, target));
          moveNoteBlog(me.login, name, target);
          const pins = await readNotePins(dir);
          if (pins.includes(name)) await writeNotePins(dir, pins.map((n) => (n === name ? target : n)));
          // A WhatsApp issue's note: the issue keeps it under its new name (lib/whatsapp-actions.ts).
          if (me.role === "owner") { try { renameActionNote(whatsappHome(), name, target); } catch { /* the next update writes a new note */ } }
          return sendJson(res, 200, { name: target });
        } catch (e) {
          return sendJson(res, 404, { error: errMsg(e) });
        }
      }

      // The whole pinned list, in order: pin, unpin and drag-reorder all send it.
      if (req.method === "PUT" && p === "/api/notes/pins") {
        const body = await readBody(req);
        if (!Array.isArray(body.order)) return sendJson(res, 400, { error: "missing order" });
        const named = (body.order as unknown[]).filter((x): x is string => typeof x === "string" && !!noteFilePath(dir, x));
        try {
          // Only notes that exist: a stale pin would pin a future note that reuses the name.
          const order = (await Promise.all(named.map(async (n) => {
            try { await fs.access(path.join(dir, n)); return n; } catch { return null; }
          }))).filter((n) => n !== null);
          await writeNotePins(dir, order);
          return sendJson(res, 200, { ok: true });
        } catch (e) {
          return sendJson(res, 500, { error: errMsg(e) });
        }
      }

      // Full-text search over titles and bodies. Every term must appear;
      // matching is case-, accent- and Turkish-i-insensitive. Title hits first.
      if (req.method === "GET" && p === "/api/notes/search") {
        const terms = foldText(url.searchParams.get("q") ?? "").split(/\s+/).filter(Boolean).slice(0, 8);
        if (!terms.length) return sendJson(res, 200, { results: [] });
        try {
          const pinned = new Set(await readNotePins(dir));
          const entries = await fs.readdir(dir, { withFileTypes: true });
          const hits: Array<{ name: string; title: string; snippet: string; pinned: boolean; modifiedAt: number; inTitle: boolean }> = [];
          for (const ent of entries) {
            const f = ent.isFile() ? noteFilePath(dir, ent.name) : null;
            if (!f) continue;
            let content: string;
            try { content = await fs.readFile(f, "utf8"); } catch { continue; }
            const lines = noteLines(content);
            const title = lines[0] ?? "";
            const body = lines.slice(1).join(" ");
            const foldedBody = foldText(body);
            const foldedTitle = foldText(title);
            if (!terms.every((t) => foldedTitle.includes(t) || foldedBody.includes(t))) continue;
            const at = terms.map((t) => foldedBody.indexOf(t)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0;
            const start = Math.max(0, at - 40);
            const snippet = `${start > 0 ? "…" : ""}${body.slice(start, start + 140).trim()}${start + 140 < body.length ? "…" : ""}`;
            hits.push({
              name: ent.name, title, snippet, pinned: pinned.has(ent.name),
              modifiedAt: await mtimeOf(f), inTitle: terms.every((t) => foldedTitle.includes(t)),
            });
          }
          hits.sort((a, b) => Number(b.inTitle) - Number(a.inTitle) || b.modifiedAt - a.modifiedAt);
          return sendJson(res, 200, { results: hits.slice(0, 50).map(({ inTitle: _, ...r }) => r) });
        } catch (e) {
          return sendJson(res, 500, { error: errMsg(e) });
        }
      }

      if (req.method === "GET" && p === "/api/notes/trash") {
        try {
          let names: string[] = [];
          try { names = await fs.readdir(trashDir); } catch {}
          const items = (await Promise.all(names.map(async (n) => {
            const f = noteFilePath(trashDir, n);
            if (!f) return null;
            try {
              const [content, deletedAt] = await Promise.all([fs.readFile(f, "utf8"), mtimeOf(f)]);
              return { name: n, title: noteSummary(content).title, deletedAt };
            } catch { return null; }
          }))).filter((x) => x !== null);
          items.sort((a, b) => b.deletedAt - a.deletedAt);
          return sendJson(res, 200, { items, days: NOTE_TRASH_DAYS });
        } catch (e) {
          return sendJson(res, 500, { error: errMsg(e) });
        }
      }

      if (req.method === "POST" && p === "/api/notes/restore") {
        const body = await readBody(req);
        const from = noteFilePath(trashDir, typeof body.name === "string" ? body.name : "");
        if (!from) return sendJson(res, 400, { error: "invalid name" });
        try {
          const name = await freeNoteName(dir, noteSlug(noteSummary(await fs.readFile(from, "utf8")).title));
          await fs.rename(from, path.join(dir, name));
          moveNoteBlog(me.login, `.trash/${String(body.name || "")}`, name);
          const now = new Date();
          await fs.utimes(path.join(dir, name), now, now);
          return sendJson(res, 200, { name, modifiedAt: await mtimeOf(path.join(dir, name)) });
        } catch (e) {
          return sendJson(res, 404, { error: errMsg(e) });
        }
      }
    }

    // ── North stars ────────────────────────────────────────────────────────
    if (req.method === "GET" && p === "/api/north-stars") {
      return sendJson(res, 200, { northStars: northStars() });
    }
    if (req.method === "POST" && p === "/api/north-stars") {
      const body = await readBody(req);
      const id = createNorthStar(String(body.title || "").trim());
      return sendJson(res, 200, { id });
    }
    const nsm = p.match(/^\/api\/north-stars\/(\d+)$/);
    if (req.method === "PATCH" && nsm && nsm[1]) {
      const body = await readBody(req);
      if (body.title) renameNorthStar(Number(nsm[1]), String(body.title).trim());
      if (Object.prototype.hasOwnProperty.call(body, "symbol")) {
        setNorthStarSymbol(Number(nsm[1]), body.symbol as string | null | undefined);
      }
      if (Object.prototype.hasOwnProperty.call(body, "color")) {
        setNorthStarColor(Number(nsm[1]), body.color as string | null | undefined);
      }
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && nsm && nsm[1]) {
      archiveNorthStar(Number(nsm[1]));
      return sendJson(res, 200, { ok: true });
    }
    const nssm = p.match(/^\/api\/north-stars\/(\d+)\/summary$/);
    if (req.method === "GET" && nssm && nssm[1]) {
      const s = northStarSummary(Number(nssm[1]));
      if (!s) return sendJson(res, 404, { error: "not found" });
      return sendJson(res, 200, s);
    }

    // Goal events (history)
    const gem = p.match(/^\/api\/goals\/(\d+)\/events$/);
    if (req.method === "GET" && gem && gem[1]) {
      return sendJson(res, 200, { events: goalEvents(Number(gem[1])) });
    }
    const gsm = p.match(/^\/api\/goals\/(\d+)\/summary$/);
    if (req.method === "GET" && gsm && gsm[1]) {
      const s = goalSummary(Number(gsm[1]));
      if (!s) return sendJson(res, 404, { error: "not found" });
      return sendJson(res, 200, s);
    }

    // ── Long-term goals ────────────────────────────────────────────────────
    if (req.method === "GET" && p === "/api/goals") {
      const includeArchived = url.searchParams.get("include") === "archived";
      // The bars beside the tasks: what got finished for each goal in the last weeks (the page draws 12).
      const finished = doneByWeek(isoWeek(new Date(Date.now() - 12 * 7 * 86_400_000)));
      const active = activeGoals().map((g) => ({ ...g, keyResults: keyResults(g.id), doneByWeek: finished.get(g.id) ?? {} }));
      const archived = includeArchived
        ? archivedGoals().map((g) => ({ ...g, keyResults: keyResults(g.id), archived: true }))
        : [];
      // Always return archivedCount so the UI can show "(N archived)" chip
      // without a second roundtrip.
      const archivedCount = includeArchived ? archived.length : archivedGoals().length;
      return sendJson(res, 200, { goals: active.concat(archived as never), archivedCount });
    }
    if (req.method === "POST" && p === "/api/goals") {
      const body = await readBody(req);
      const id = write(() => createGoal({
        title: String(body.title || "").trim(),
        definition: String(body.definition || "").trim() || String(body.title || "").trim(),
        northStar: (body.northStar as string) || null,
        targetDate: (body.targetDate as string) || null
      }));
      return sendJson(res, 200, { id });
    }
    const gm = p.match(/^\/api\/goals\/(\d+)$/);
    if (req.method === "PATCH" && gm && gm[1]) {
      const body = await readBody(req);
      write(() => patchGoal(Number(gm[1]), body as never));
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && gm && gm[1]) {
      // Soft-archive by default. Pass ?permanent=true to hard-delete.
      // Hard delete is gated by the UI to only show on already-archived goals.
      if (url.searchParams.get("permanent") === "true") {
        write(() => destroyGoal(Number(gm[1])));
      } else {
        write(() => patchGoal(Number(gm[1]), { status: "killed" }));
      }
      return sendJson(res, 200, { ok: true });
    }
    const krm = p.match(/^\/api\/goals\/(\d+)\/key-results$/);
    if (req.method === "POST" && krm && krm[1]) {
      const body = await readBody(req);
      const id = write(() => createKeyResult({
        goalId: Number(krm[1]),
        title: String(body.title || "").trim()
      }));
      return sendJson(res, 200, { id });
    }
    const krpm = p.match(/^\/api\/key-results\/(\d+)$/);
    if (req.method === "PATCH" && krpm && krpm[1]) {
      const body = await readBody(req);
      if (typeof body.done === "boolean") write(() => setKeyResultDone(Number(krpm[1]), body.done as boolean));
      if (typeof body.title === "string") write(() => renameKeyResult(Number(krpm[1]), body.title as string));
      if ("targetDate" in body) {
        const v = body.targetDate;
        write(() => setKeyResultTargetDate(Number(krpm[1]), typeof v === "string" && v ? v : null));
      }
      if (body.progressSource === "publisher" || body.progressSource === null) {
        const source = body.progressSource;
        const target = typeof body.publisherTarget === "number" ? body.publisherTarget : undefined;
        write(() => setKeyResultSource(Number(krpm[1]), source, target));
      }
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && krpm && krpm[1]) {
      write(() => deleteKeyResult(Number(krpm[1])));
      return sendJson(res, 200, { ok: true });
    }
    const krMoveM = p.match(/^\/api\/key-results\/(\d+)\/move$/);
    if (req.method === "POST" && krMoveM && krMoveM[1]) {
      const body = await readBody(req);
      const dir = body.direction === "up" || body.direction === "down" ? body.direction : null;
      if (!dir) return sendJson(res, 400, { ok: false, error: "direction must be 'up' or 'down'" });
      write(() => moveKeyResult(Number(krMoveM[1]), dir));
      return sendJson(res, 200, { ok: true });
    }
    const krReorderM = p.match(/^\/api\/key-results\/(\d+)\/reorder$/);
    if (req.method === "POST" && krReorderM && krReorderM[1]) {
      const body = await readBody(req);
      const idx = typeof body.targetIndex === "number" ? body.targetIndex : -1;
      if (idx < 0) return sendJson(res, 400, { ok: false, error: "targetIndex required" });
      write(() => reorderKeyResult(Number(krReorderM[1]), idx));
      return sendJson(res, 200, { ok: true });
    }

    // "Fix wording" on a task or parked item: returns the fixed text, the
    // client saves it like an edit and offers Undo.
    if (req.method === "POST" && p === "/api/tidy-text") {
      const body = await readBody(req);
      try { return sendJson(res, 200, { text: await tidyText(String(body.text ?? "")) }); }
      catch (e) { return sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) }); }
    }

    // ── Ideas ─────────────────────────────────────────────────────────────
    if (req.method === "GET" && p === "/api/ideas") {
      return sendJson(res, 200, { ideas: listIdeas() });
    }
    if (req.method === "POST" && p === "/api/ideas") {
      const body = await readBody(req);
      const text = String(body.text || "").trim();
      if (!text) return sendJson(res, 400, { error: "text required" });
      const id = write(() => createIdea(text));
      return sendJson(res, 200, { id });
    }
    const ideaM = p.match(/^\/api\/ideas\/(\d+)$/);
    if (req.method === "PATCH" && ideaM && ideaM[1]) {
      const body = await readBody(req);
      if (typeof body.hidden === "boolean") write(() => setIdeaHidden(Number(ideaM[1]), body.hidden as boolean));
      if (typeof body.text === "string" && body.text.trim()) write(() => renameIdea(Number(ideaM[1]), body.text as string));
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && ideaM && ideaM[1]) {
      write(() => deleteIdea(Number(ideaM[1])));
      return sendJson(res, 200, { ok: true });
    }
    const ideaReorderM = p.match(/^\/api\/ideas\/(\d+)\/reorder$/);
    if (req.method === "POST" && ideaReorderM && ideaReorderM[1]) {
      const body = await readBody(req);
      const idx = Number(body.index);
      if (!Number.isFinite(idx)) return sendJson(res, 400, { error: "index required" });
      write(() => reorderIdea(Number(ideaReorderM[1]), idx));
      return sendJson(res, 200, { ok: true });
    }

    // ── The character's memory (70_Self/) and Mana, the companion. Owner only;
    // local hits without a tailscale identity count as the owner, as they do
    // for the MCP server and the nightly jobs.
    if (p.startsWith("/api/character/")) {
      if (user.role !== "owner") return sendJson(res, 403, { error: "owner only" });
      const character = await characterReady;
      const body = req.method === "GET" ? {} : await readBody(req).catch(() => ({}));
      const reply = await dispatch(character, req.method!, p, url.searchParams, body, {
        // The nightly sleep first extracts any companion day the idle timer missed.
        beforeSleep: async () => catchUp(character, await (await companionReady).recentConversations(3)),
      });
      return sendJson(res, reply?.status ?? 404, reply?.body ?? { error: "not found" });
    }
    if (p.startsWith("/api/companion/")) {
      if (user.role !== "owner") return sendJson(res, 403, { error: "owner only" });
      const companion = await companionReady;
      if (req.method === "POST" && p === "/api/companion/turn") {
        const body = await readBody(req).catch(() => ({}));
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "connection": "keep-alive", "x-accel-buffering": "no" });
        // A closed bubble doesn't cancel the turn: it finishes and is remembered, like handleChat.
        await streamCompanionTurn(companion, body, frame => { try { res.write(frame); } catch { /* client gone */ } });
        return void res.end();
      }
      const body = req.method === "GET" ? {} : await readBody(req).catch(() => ({}));
      const reply = await dispatchCompanion(companion, req.method!, p, url.searchParams, body);
      return sendJson(res, reply?.status ?? 404, reply?.body ?? { error: "not found" });
    }

    // ── Sentinel memory: scope is derived from the authenticated resident,
    // never from a user-supplied login or vault path.
    if (req.method === "GET" && p === "/api/memory/context") {
      const domain = url.searchParams.get("domain") || undefined;
      if (domain && !["general", "work", "family", "faith", "wellbeing"].includes(domain)) return sendJson(res, 400, { error: "Unknown memory domain" });
      const query = url.searchParams.get("query") || "";
      if (query.length > 8000) return sendJson(res, 400, { error: "Context query is too long" });
      // folders + maxMatches serve get_relevant_context; explain=1 adds the
      // raw hybrid candidates for the eval calibration (owner only).
      const folders = url.searchParams.get("folders")?.split(",").map(f => f.trim()).filter(Boolean);
      const maxMatches = Number(url.searchParams.get("maxMatches")) || undefined;
      const explain = url.searchParams.get("explain") === "1" && user.role === "owner";
      // core=0: without the core context, for a chat whose prompt holds it.
      const includeFoundation = url.searchParams.get("core") !== "0";
      // A small model reads the results for the owner's agents; reader=0 skips it (faster, finds less).
      const reader = user.role === "owner" && url.searchParams.get("reader") !== "0";
      return sendJson(res, 200, await memoryContext(vaultRootForUser(user), query, { domain: domain as MemoryDomain | undefined, project: url.searchParams.get("project") || undefined, folders, maxMatches, explain, includeFoundation, reader }));
    }
    if (req.method === "GET" && p === "/api/memory/sentinel-status") {
      // The owner's status also carries each memory job's last good run
      // (lib/jobs.ts), which is what MCP memory_status shows agents.
      const vault = vaultRootForUser(user);
      const status = await sentinelStatus(vault);
      return sendJson(res, 200, user.role === "owner" ? { ...status, jobs: jobHealth(), consolidation: await consolidationStatus(vault) } : status);
    }
    if (req.method === "POST" && p === "/api/memory/remember") {
      const body = await readBody(req);
      if (typeof body.authorization !== "string" || !body.authorization.trim()) return sendJson(res, 400, { error: "authorization is required: his words, or the standing rule the save falls under" });
      const domain = typeof body.domain === "string" ? body.domain : undefined;
      if (domain && !["general", "work", "family", "faith", "wellbeing"].includes(domain)) return sendJson(res, 400, { error: "Unknown memory domain" });
      const result = await remember(vaultRootForUser(user), { text: String(body.text || ""), source: String(body.source || ""), authorization: body.authorization, domain: domain as MemoryDomain | undefined, project: typeof body.project === "string" ? body.project : undefined, kind: "fact", infer: false, writerAgent: writerAgent(body) });
      return sendJson(res, 200, result);
    }
    if (req.method === "POST" && p === "/api/memory/capture") {
      if (user.role !== "owner") return sendJson(res, 403, { error: "Automatic capture is enabled only for the owner" });
      const body = await readBody(req);
      return sendJson(res, 200, await remember(vaultRootForUser(user), { text: String(body.text || ""), source: String(body.source || ""), writerAgent: writerAgent(body) }));
    }
    if (req.method === "POST" && p === "/api/memory/index") {
      if (user.role !== "owner") return sendJson(res, 403, { error: "owner only" });
      // Full reconcile of the derived index; ?rebuild=1 rebuilds it from
      // scratch behind the alias (tools/memory/rebuild.mjs). ?wait=1 is the
      // nightly memory-index job: answer when done, so a failure reaches the
      // job runner instead of only this server's log.
      const vault = vaultRootForUser(user);
      const run = () => url.searchParams.get("rebuild") === "1" ? rebuildMemoryIndex(vault) : indexVault(vault);
      if (url.searchParams.get("wait") === "1") return sendJson(res, 200, await run());
      void run().catch(() => console.error("[memory] indexing failed; recall keeps the last good index"));
      return sendJson(res, 202, { started: true });
    }
    // The Sunday consolidation (lib/memory-consolidate.ts), run by the
    // gardener job with ?wait=1 so a failure reaches the job runner.
    // ?dryRun=1 plans and reports without changing anything.
    if (req.method === "POST" && p === "/api/memory/consolidate") {
      if (user.role !== "owner") return sendJson(res, 403, { error: "owner only" });
      const dryRun = url.searchParams.get("dryRun") === "1";
      const run = async () => {
        const report = await consolidateMemory(vaultRootForUser(user), { dryRun });
        if (!dryRun) notifyConsolidation(report);
        return report;
      };
      if (url.searchParams.get("wait") === "1") return sendJson(res, 200, await run());
      void run().catch(e => console.error(`[memory] consolidation failed: ${e instanceof Error ? e.message : e}`));
      return sendJson(res, 202, { started: true });
    }
    if (req.method === "POST" && p === "/api/memory/consolidate/revert") {
      if (user.role !== "owner") return sendJson(res, 403, { error: "owner only" });
      const body = await readBody(req);
      return sendJson(res, 200, await revertConsolidation(vaultRootForUser(user), String(body.run || ""), writerAgent(body)));
    }
    // Vault files written outside the cockpit (MCP commit_memory_update,
    // append_decision) reindex right away instead of waiting for the
    // 10-minute reconcile. Non-curated paths are ignored.
    if (req.method === "POST" && p === "/api/memory/reindex") {
      const body = await readBody(req);
      const files = Array.isArray(body.files) ? body.files.filter((f: unknown): f is string => typeof f === "string").slice(0, 50) : [];
      return sendJson(res, 200, await reindexMemoryFiles(vaultRootForUser(user), files));
    }
    // ── Scheduled job health (lib/jobs.ts). scripts/run-job.sh posts every run.
    if (req.method === "POST" && p === "/api/jobs/runs") {
      if (user.role !== "owner") return sendJson(res, 403, { error: "owner only" });
      let run;
      try { run = parseJobRun(await readBody(req)); }
      catch (e) { return sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) }); }
      return sendJson(res, 200, { ok: true, id: recordJobRun(run, OWNER_LOGIN) });
    }
    if (req.method === "GET" && p === "/api/jobs") {
      if (user.role !== "owner") return sendJson(res, 403, { error: "owner only" });
      return sendJson(res, 200, { jobs: jobHealth() });
    }
    if (req.method === "POST" && p === "/api/memory/retry") {
      if (user.role !== "owner") return sendJson(res, 403, { error: "owner only" });
      const vault = vaultRootForUser(user);
      return sendJson(res, 200, await retryCaptures(vault, source => heldSourceText(vault, source, userMessageContent)));
    }
    // What was saved lately, newest first: the list in Settings → Memory.
    if (req.method === "GET" && p === "/api/memory/recent") {
      const limit = Math.min(50, Math.max(1, Math.floor(Number(url.searchParams.get("limit"))) || 20));
      const offset = Math.max(0, Math.floor(Number(url.searchParams.get("offset"))) || 0);
      return sendJson(res, 200, await recentFacts(vaultRootForUser(user), { limit, offset }));
    }
    const forgetMatch = p.match(/^\/api\/memory\/entries\/([a-f0-9-]{36})$/);
    if (req.method === "GET" && forgetMatch?.[1]) return sendJson(res, 200, await inspectMemory(vaultRootForUser(user), forgetMatch[1]));
    if (req.method === "PUT" && forgetMatch?.[1]) {
      const body = await readBody(req);
      return sendJson(res, 200, await reviseMemory(vaultRootForUser(user), forgetMatch[1], { text: String(body.text || ""), source: String(body.source || ""), authorization: String(body.authorization || ""), writerAgent: writerAgent(body) }));
    }
    if (req.method === "DELETE" && forgetMatch?.[1]) {
      const body = await readBody(req);
      await forgetMemory(vaultRootForUser(user), forgetMatch[1], String(body.authorization || ""), writerAgent(body));
      return sendJson(res, 200, { forgotten: true });
    }

    // ── Memory / distillation ──────────────────────────────────────────────
    // Per-user opt-in nightly distillation. Settings keys are namespaced
    // (`user:<login>:distillation.*`) so each user manages their own toggle
    // independently. The actual run happens out-of-process via the distill
    // script — this endpoint spawns it; the launchd plist runs it nightly.
    if (req.method === "GET" && p === "/api/memory/status") {
      const me = userFromRequest(req);
      const ns = `user:${me.login}:distillation`;
      const enabledRaw = allSettings()[`${ns}.enabled`];
      const enabled = enabledRaw === undefined
        ? me.role === "owner"  // default: owner ON, members OFF
        : enabledRaw === "true" || enabledRaw === "1";
      const lastRun = allSettings()[`${ns}.last_run`] ?? null;
      const lastStatus = allSettings()[`${ns}.last_status`] ?? null;
      // List pending proposal files in {their vault}/proposed/
      const vault = vaultRootForUser(me);
      const proposedDir = path.join(vault, "proposed");
      const pending: Array<{ name: string; bytes: number; mtime: number }> = [];
      try {
        const entries = await fs.readdir(proposedDir);
        for (const name of entries) {
          if (!/^distillation-.+\.md$/.test(name)) continue;
          const st = await fs.stat(path.join(proposedDir, name));
          if (st.isFile()) pending.push({ name, bytes: st.size, mtime: Math.floor(st.mtimeMs / 1000) });
        }
        pending.sort((a, b) => b.mtime - a.mtime);
      } catch {}
      return sendJson(res, 200, { enabled, lastRun, lastStatus, pending, sentinel: me.role === "owner" ? await sentinelStatus(vault) : null });
    }
    if (req.method === "POST" && p === "/api/memory/toggle") {
      const me = userFromRequest(req);
      const body = await readBody(req);
      const enabled = body.enabled === true || body.enabled === "true" || body.enabled === 1;
      setSetting(`user:${me.login}:distillation.enabled`, enabled ? "true" : "false");
      return sendJson(res, 200, { ok: true, enabled });
    }
    if (req.method === "POST" && p === "/api/memory/run-now") {
      // Spawn the distill script for this user only, in the background.
      // Returns immediately; client polls /api/memory/status for progress.
      const me = userFromRequest(req);
      const scriptPath = path.join(DASHBOARD_ROOT, "dist", "scripts", "distill.mjs");
      try {
        const { spawn } = await import("node:child_process");
        const child = spawn(process.execPath, [scriptPath, "--user", me.login, "--since", "24"], {
          stdio: "ignore",
          detached: true,
          env: { ...process.env },
        });
        child.unref();
        return sendJson(res, 202, { ok: true, started: true });
      } catch (e) {
        return sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
    }
    // List the user's accumulated memory files (observations / decisions /
    // patterns). Drives the "Memory files" section in the Settings → Memory UI.
    if (req.method === "GET" && p === "/api/memory/files") {
      const me = userFromRequest(req);
      const vault = vaultRootForUser(me);
      const files: Array<{ name: string; relPath: string; sizeBytes: number; modifiedAt: number; group: string }> = [];
      const addFiles = async (group: string, subdir: string, filter: (n: string) => boolean): Promise<void> => {
        const dir = path.join(vault, subdir);
        try {
          for (const n of await fs.readdir(dir)) {
            if (!filter(n)) continue;
            const abs = path.join(dir, n);
            const st = await fs.stat(abs);
            if (st.isFile()) {
              files.push({
                name: n,
                relPath: path.join(subdir, n),
                sizeBytes: st.size,
                modifiedAt: Math.floor(st.mtimeMs / 1000),
                group,
              });
            }
          }
        } catch {
          // dir doesn't exist yet — fine, just no files
        }
      };
      await addFiles("Profile", "00_Core", (n) => n === "profile.md");
      await addFiles("Observations", "10_Now", (n) => /^observations-\d{4}-\d{2}\.md$/.test(n));
      await addFiles("Decisions", "30_Decisions", (n) => n === "decision-log.md");
      await addFiles("Patterns", "40_Patterns", (n) => /\.md$/.test(n));
      files.sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
      return sendJson(res, 200, { files });
    }
    // Read the content of one memory file. relPath is the path under the
    // user's vault root (already user-scoped). Whitelisted to the same
    // dirs the listing endpoint scans.
    const memFileMatch = p.match(/^\/api\/memory\/files\/(.+)$/);
    if (req.method === "GET" && memFileMatch && memFileMatch[1] && !p.startsWith("/api/memory/files/proposals")) {
      const me = userFromRequest(req);
      const vault = vaultRootForUser(me);
      const rel = decodeURIComponent(memFileMatch[1]);
      const abs = path.resolve(vault, rel);
      if (!abs.startsWith(vault + path.sep)) return sendJson(res, 403, { error: "forbidden" });
      const allowed = rel === "00_Core/profile.md" || rel.startsWith("10_Now/") || rel.startsWith("30_Decisions/") || rel.startsWith("40_Patterns/");
      if (!allowed) return sendJson(res, 403, { error: "forbidden path" });
      try {
        const content = await fs.readFile(abs, "utf8");
        return sendJson(res, 200, { relPath: rel, content });
      } catch {
        return sendJson(res, 404, { error: "not found" });
      }
    }
    // Hand-edit a memory file from the Memory tab. Same per-user scope and
    // path whitelist as the read above. Used to correct/curate profile.md and
    // any other memory file without going through the nightly reflection.
    if (req.method === "PUT" && memFileMatch && memFileMatch[1] && !p.startsWith("/api/memory/files/proposals")) {
      const me = userFromRequest(req);
      const vault = vaultRootForUser(me);
      const rel = decodeURIComponent(memFileMatch[1]);
      const abs = path.resolve(vault, rel);
      if (!abs.startsWith(vault + path.sep)) return sendJson(res, 403, { error: "forbidden" });
      const allowed = rel === "00_Core/profile.md" || rel.startsWith("10_Now/") || rel.startsWith("30_Decisions/") || rel.startsWith("40_Patterns/");
      if (!allowed) return sendJson(res, 403, { error: "forbidden path" });
      const body = await readBody(req);
      if (typeof body.content !== "string") return sendJson(res, 400, { error: "content required" });
      try {
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, body.content, "utf8");
        return sendJson(res, 200, { ok: true, relPath: rel, sizeBytes: Buffer.byteLength(body.content, "utf8") });
      } catch (e) {
        return sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
    }

    // Approve a distillation draft — parse its section headers, append each
    // section's bullets to the right target file, then move the proposal
    // to reviewed/ so it doesn't show up in the pending list again. Per-user
    // scoped; users can only approve drafts in their own vault.
    if (req.method === "POST" && p === "/api/memory/approve") {
      const me = userFromRequest(req);
      const vault = vaultRootForUser(me);
      const body = await readBody(req);
      const proposalName = String(body.proposal || "");
      if (!/^distillation-[\w-]+\.md$/.test(proposalName)) {
        return sendJson(res, 400, { error: "invalid proposal name" });
      }
      const proposalAbs = path.join(vault, "proposed", proposalName);
      let raw: string;
      try {
        raw = await fs.readFile(proposalAbs, "utf8");
      } catch {
        return sendJson(res, 404, { error: "proposal not found" });
      }
      // Parse: section headers ("## profile.md ...", "## observations-...md ..."),
      // bullets ("- entry — _\"quote\"_"). Drop "(no new signal)" placeholders.
      type Section = { target: string; entries: string[] };
      const sections: Section[] = [];
      let current: Section | null = null;
      for (const line of raw.split("\n")) {
        const h = line.match(/^##\s+([\w/.-]+\.md)/);
        if (h && h[1]) {
          current = { target: h[1], entries: [] };
          sections.push(current);
          continue;
        }
        const bullet = line.match(/^-\s+(.+)$/);
        if (bullet && bullet[1] && current) {
          const txt = bullet[1].trim();
          if (txt.startsWith("(no new signal)")) continue;
          current.entries.push(txt);
        }
      }
      // Map each section.target → real vault path. Patterns get one file
      // per pattern name (parsed from `**pattern-name**: ...`).
      const written: Array<{ target: string; entries: number; path: string }> = [];
      for (const sec of sections) {
        if (!sec.entries.length) continue;
        // Group entries by destination file. For profile/observations/decisions
        // all entries land in one file. For patterns we split by name.
        const buckets = new Map<string, string[]>();
        const push = (rel: string, line: string): void => {
          const arr = buckets.get(rel) ?? [];
          arr.push(line);
          buckets.set(rel, arr);
        };
        if (sec.target === "profile.md") {
          for (const e of sec.entries) push("00_Core/profile.md", `- ${e}`);
        } else if (/^observations-\d{4}-\d{2}\.md$/.test(sec.target)) {
          for (const e of sec.entries) push(`10_Now/${sec.target}`, `- ${e}`);
        } else if (sec.target === "decision-log.md") {
          for (const e of sec.entries) push("30_Decisions/decision-log.md", `- ${e}`);
        } else if (sec.target.startsWith("40_Patterns/") || sec.target === "<name>.md") {
          // Pattern entries start with **pattern-name**: ...
          for (const e of sec.entries) {
            const m = e.match(/^\*\*([\w-]+)\*\*:\s*(.+)$/);
            const slug = m && m[1] ? m[1] : "uncategorized";
            const body = m && m[2] ? m[2] : e;
            push(`40_Patterns/${slug}.md`, `- ${body}`);
          }
        } else {
          continue;
        }
        for (const [rel, lines] of buckets) {
          const abs = path.join(vault, rel);
          await fs.mkdir(path.dirname(abs), { recursive: true });
          const today = new Date().toISOString().slice(0, 10);
          // Append-only with a date header so future reads can scan by date.
          const header = `\n\n## ${today}\n`;
          let existing = "";
          try { existing = await fs.readFile(abs, "utf8"); } catch {}
          const next = (existing.trim() ? existing.trimEnd() : `# ${path.basename(rel, ".md")}`) + header + lines.join("\n") + "\n";
          await fs.writeFile(abs, next, "utf8");
          written.push({ target: rel, entries: lines.length, path: abs });
        }
      }
      // Move proposal to reviewed/ so it stops showing in pending.
      try {
        const reviewedDir = path.join(vault, "proposed", "reviewed");
        await fs.mkdir(reviewedDir, { recursive: true });
        await fs.rename(proposalAbs, path.join(reviewedDir, proposalName));
      } catch {}
      return sendJson(res, 200, { ok: true, written });
    }

    // Fetch the content of a specific pending proposal for review.
    const proposalMatch = p.match(/^\/api\/memory\/proposals\/(distillation-[\w-]+\.md)$/);
    if (req.method === "GET" && proposalMatch && proposalMatch[1]) {
      const me = userFromRequest(req);
      const vault = vaultRootForUser(me);
      const fname = proposalMatch[1];
      const abs = path.resolve(path.join(vault, "proposed"), fname);
      if (!abs.startsWith(path.join(vault, "proposed") + path.sep)) {
        return sendJson(res, 403, { error: "forbidden" });
      }
      try {
        const content = await fs.readFile(abs, "utf8");
        return sendJson(res, 200, { name: fname, content });
      } catch {
        return sendJson(res, 404, { error: "not found" });
      }
    }

    // ── Context Files inspector ────────────────────────────────────────────
    // Lists every .md file the user's mentor could see, with a loaded-status
    // classification. Owner gets the whole vault (he owns the Palace); members
    // get their per-user subtree. Backs Settings → Context.
    if (req.method === "GET" && p === "/api/context-files") {
      const me = userFromRequest(req);
      const vault = vaultRootForUser(me);
      const alwaysLoaded = new Set(alwaysLoadedRels());
      const personaDocs = new Map<string, string>(); // relPath → persona key
      for (const [persona, rel] of Object.entries(PERSONA_DOCS)) personaDocs.set(rel, persona);

      const SKIP_DIRS = new Set(["node_modules", "dist", "build", ".cache", ".turbo", ".next"]);
      const walk = async (rel: string): Promise<Array<{ rel: string; abs: string; bytes: number; mtimeMs: number }>> => {
        const out: Array<{ rel: string; abs: string; bytes: number; mtimeMs: number }> = [];
        const here = rel ? path.join(vault, rel) : vault;
        let entries: import("node:fs").Dirent[];
        try { entries = await fs.readdir(here, { withFileTypes: true }); } catch { return out; }
        for (const e of entries) {
          if (e.name.startsWith(".")) continue; // .git, .DS_Store, etc.
          if (SKIP_DIRS.has(e.name)) continue;
          const childRel = rel ? `${rel}/${e.name}` : e.name;
          // Skip distillation drafts (already shown in Settings → Memory),
          // and any built JS bundles dirs that happen to contain stray .md.
          if (childRel === LEGACY_APP_DATA.proposals || childRel.endsWith("/public/dist")) continue;
          if (e.isDirectory()) {
            const sub = await walk(childRel);
            out.push(...sub);
          } else if (e.isFile() && e.name.toLowerCase().endsWith(".md")) {
            try {
              const st = await fs.stat(path.join(here, e.name));
              out.push({ rel: childRel, abs: path.join(here, e.name), bytes: st.size, mtimeMs: st.mtimeMs });
            } catch {}
          }
        }
        return out;
      };

      const found = await walk("");
      const files = found.map((f) => {
        let loaded: "always" | "persona" | "no" = "no";
        let loadedNote: string | null = null;
        if (alwaysLoaded.has(f.rel)) {
          loaded = "always";
        } else if (personaDocs.has(f.rel)) {
          loaded = "persona";
          loadedNote = `loaded when persona = ${personaDocs.get(f.rel)}`;
        }
        const dir = f.rel.includes("/") ? f.rel.slice(0, f.rel.lastIndexOf("/")) : "(root)";
        return {
          relPath: f.rel,
          dir,
          name: f.rel.includes("/") ? f.rel.slice(f.rel.lastIndexOf("/") + 1) : f.rel,
          bytes: f.bytes,
          modifiedAt: Math.floor(f.mtimeMs / 1000),
          // Rough token estimate: ~4 bytes/token for English markdown. Off by
          // ±20% but close enough for "is this expensive" judgement.
          approxTokens: Math.round(f.bytes / 4),
          loaded,
          loadedNote,
        };
      });
      // Sort: always-loaded first (so they jump out), then persona, then by path.
      const order = { always: 0, persona: 1, no: 2 } as const;
      files.sort((a, b) => order[a.loaded] - order[b.loaded] || a.relPath.localeCompare(b.relPath));

      const totalBytes = files.reduce((s, f) => s + f.bytes, 0);
      const loadedBytes = files.filter((f) => f.loaded === "always").reduce((s, f) => s + f.bytes, 0);
      return sendJson(res, 200, {
        vaultRoot: vault,
        scope: me.role === "owner" ? "vault" : `users/${me.slug}`,
        files,
        totals: {
          fileCount: files.length,
          totalBytes,
          totalTokensApprox: Math.round(totalBytes / 4),
          alwaysLoadedBytes: loadedBytes,
          alwaysLoadedTokensApprox: Math.round(loadedBytes / 4),
        },
      });
    }

    // Read the content of one context file. relPath is already user-scoped
    // (relative to the user's effective vault root). .md only, must resolve
    // inside the vault — same security model as /api/memory/files.
    const ctxFileMatch = p.match(/^\/api\/context-files\/(.+)$/);
    if (req.method === "GET" && ctxFileMatch && ctxFileMatch[1]) {
      const me = userFromRequest(req);
      const vault = vaultRootForUser(me);
      const rel = decodeURIComponent(ctxFileMatch[1]);
      if (!rel.toLowerCase().endsWith(".md")) return sendJson(res, 415, { error: ".md only" });
      const abs = path.resolve(vault, rel);
      if (!abs.startsWith(vault + path.sep) && abs !== vault) return sendJson(res, 403, { error: "forbidden" });
      try {
        const content = await fs.readFile(abs, "utf8");
        return sendJson(res, 200, { relPath: rel, content });
      } catch {
        return sendJson(res, 404, { error: "not found" });
      }
    }

    // Been to is private per signed-in resident, including every child pin.
    if (p === "/api/been-to" || p.startsWith("/api/been-to/")) {
      try {
        if (p === "/api/been-to/places" && req.method === "GET") {
          const places = await beenToPlaces.search(url.searchParams.get("country") || "", url.searchParams.get("q") || "");
          return sendJson(res, 200, { places });
        }
        if (p === "/api/been-to" && req.method === "GET") return sendJson(res, 200, beenTo.list(user.login));
        if (p === "/api/been-to/import" && req.method === "POST") {
          const body = await readBody(req, 2 * 1024 * 1024);
          return sendJson(res, 200, beenTo.importCulturia(user.login, body.entries));
        }
        const country = p.match(/^\/api\/been-to\/countries\/([A-Za-z]{2,3})$/);
        if (country && req.method === "PATCH") return sendJson(res, 200, { country: beenTo.saveCountry(user.login, country[1]!, await readBody(req)) });
        if (p === "/api/been-to/cities" && req.method === "POST") return sendJson(res, 201, { city: beenTo.addCity(user.login, await readBody(req)) });
        const city = p.match(/^\/api\/been-to\/cities\/([1-9]\d*)$/);
        if (city && req.method === "PATCH") return sendJson(res, 200, { city: beenTo.patchCity(user.login, Number(city[1]), await readBody(req)) });
        if (city && req.method === "DELETE") {
          beenTo.deleteCity(user.login, Number(city[1]));
          return sendJson(res, 200, { ok: true });
        }
        return sendJson(res, 404, { error: "Travel action not found." });
      } catch (error) {
        if (error instanceof BeenToError) return sendJson(res, error.status, { error: error.message });
        if (error instanceof SyntaxError) return sendJson(res, 400, { error: "Choose a valid JSON export." });
        throw error;
      }
    }

    // Usage of Mana's own apps, read on demand by chat and agents (usage_get).
    // Read-only; raw usage is never pushed anywhere (2026-12-03).
    // The usage log: the client posts batches of meaningful actions (a surah
    // listened to, an app or note opened). sendBeacon posts text/plain, so the
    // body is parsed whatever its content type. Guests are never logged.
    if (p === "/api/usage/events" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({})) as { events?: unknown };
      return sendJson(res, 200, { stored: recordUsageEvents(db, user.login, body?.events, deviceOf(req.headers["user-agent"] as string | undefined)) });
    }
    if (p === "/api/usage" && req.method === "GET") {
      try {
        const dir = notesRootFor(user);
        let noteMtimes: { name: string; mtime: number }[] = [];
        try {
          const names = (await fs.readdir(dir)).filter((n) => n.endsWith(".md") && !n.startsWith("."));
          noteMtimes = await Promise.all(names.map(async (n) => ({ name: n.slice(0, -3), mtime: Math.floor((await fs.stat(path.join(dir, n))).mtimeMs / 1000) })));
        } catch { /* no notes folder yet */ }
        const surahs = new Map(quranText.surahs().map((m) => [m.n, m.name]));
        return sendJson(res, 200, usageSummary(db, user.login, {
          app: url.searchParams.get("app") || "all", from: url.searchParams.get("from") || undefined, to: url.searchParams.get("to") || undefined,
          surahName: (n) => surahs.get(n) ?? null, noteMtimes,
        }));
      } catch (error) {
        if (error instanceof UsageError) return sendJson(res, 400, { error: error.message });
        throw error;
      }
    }

    // Quran: Tanzil's text per surah, and each member's own notes and reading spot.
    if (p === "/api/quran" || p.startsWith("/api/quran/")) {
      try {
        if (p === "/api/quran" && req.method === "GET") {
          return sendJson(res, 200, { version: quranText.version, surahs: quranText.surahs(), recordings: quranText.recordings(), qcf: quranQcf.version, ...quran.overview(user.login) });
        }
        // The printed-mushaf script, a page at a time: its lines (about 1 KB)
        // and its King Fahd font (15 to 85 KB), each cached for a year at a
        // versioned URL.
        const qcfPage = p.match(/^\/api\/quran\/qcf\/(\d{1,3})$/);
        if (qcfPage && req.method === "GET") {
          const body = quranQcf.page(Number(qcfPage[1]));
          if (!body) return sendJson(res, 404, { error: "No such mushaf page." });
          if (url.searchParams.get("v") === body.version) res.setHeader("cache-control", "private, max-age=31536000, immutable");
          return sendJson(res, 200, body);
        }
        const qcfFont = p.match(/^\/api\/quran\/qcf\/(\d{1,3})\.woff2$/);
        if (qcfFont && req.method === "GET") {
          const file = quranQcf.fontFile(Number(qcfFont[1]));
          if (!file) return sendJson(res, 404, { error: "No such mushaf page." });
          const { size } = await fs.stat(file);
          res.writeHead(200, { "content-type": "font/woff2", "content-length": size, "cache-control": "private, max-age=31536000, immutable" });
          createReadStream(file).pipe(res);
          return;
        }
        // His favourite recordings, one file per ayah; the URL carries the
        // recording's version, so each file is cached for a year.
        const recording = p.match(/^\/api\/quran\/recording\/([a-z0-9-]+)\/(\d{3})(\d{3})\.mp3$/);
        if (recording && req.method === "GET") {
          const file = quranText.recordingFile(recording[1]!, Number(recording[2]), Number(recording[3]));
          if (!file) return sendJson(res, 404, { error: "Mana has no recording of this ayah." });
          const info = await fs.stat(file).catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return null;
            throw error;
          });
          if (!info?.isFile()) return sendJson(res, 404, { error: "Mana has no recording of this ayah." });
          const { size } = info;
          res.writeHead(200, { "content-type": "audio/mpeg", "content-length": size, "cache-control": "private, max-age=31536000, immutable" });
          createReadStream(file).pipe(res);
          return;
        }
        const surahText = p.match(/^\/api\/quran\/surah\/(\d{1,3})$/);
        if (surahText && req.method === "GET") {
          const body = quranText.surah(surahNumber(surahText[1]));
          // The text never changes for a version, so a versioned URL is cached
          // for a year and a surah read once opens instantly after that.
          if (url.searchParams.get("v") === body.version) res.setHeader("cache-control", "private, max-age=31536000, immutable");
          return sendJson(res, 200, body);
        }
        const surahTranslation = p.match(/^\/api\/quran\/translation\/([a-z]{2})\/(\d{1,3})$/);
        if (surahTranslation && req.method === "GET") {
          const body = quranText.translation(surahTranslation[1], surahNumber(surahTranslation[2]));
          if (url.searchParams.get("v") === body.version) res.setHeader("cache-control", "private, max-age=31536000, immutable");
          return sendJson(res, 200, body);
        }
        const surahTajweed = p.match(/^\/api\/quran\/tajweed\/(\d{1,3})$/);
        if (surahTajweed && req.method === "GET") {
          const body = quranText.tajweed(surahNumber(surahTajweed[1]));
          if (url.searchParams.get("v") === body.version) res.setHeader("cache-control", "private, max-age=31536000, immutable");
          return sendJson(res, 200, body);
        }
        if (p === "/api/quran/layout" && req.method === "GET") {
          const body = quranText.layout();
          if (url.searchParams.get("v") === body.version) res.setHeader("cache-control", "private, max-age=31536000, immutable");
          return sendJson(res, 200, body);
        }
        // Recite to find: one take of his recitation as a 16 kHz mono WAV,
        // heard by the Quran-trained Whisper on this box, matched to the ayah(s).
        if (p === "/api/quran/listen" && req.method === "POST") {
          const audio = await readRawBody(req, 2 * 1024 * 1024);
          if (audio.length < 1024) return sendJson(res, 400, { error: "No recitation came through. Try again." });
          const nearRef = url.searchParams.get("near")?.match(/^(\d{1,3}):(\d{1,3})$/);
          const near = nearRef ? { surah: Number(nearRef[1]), ayah: Number(nearRef[2]) } : undefined;
          const fd = new FormData();
          fd.append("file", new Blob([new Uint8Array(audio)], { type: "audio/wav" }), "recitation.wav");
          fd.append("response_format", "json");
          fd.append("language", "ar");
          const audioCtx = whisperAudioCtx(audio);
          if (audioCtx) fd.append("audio_ctx", String(audioCtx));
          const wr = await fetch(`${QURAN_WHISPER_URL}/inference`, { method: "POST", body: fd, signal: AbortSignal.timeout(20_000) }).catch(() => null);
          if (!wr?.ok) {
            console.error(`[quran] listen: Quran whisper ${wr ? wr.status : "unreachable"} at ${QURAN_WHISPER_URL}`);
            return sendJson(res, 503, { error: "Recite to find can't hear right now: its speech service isn't running." });
          }
          const data = await wr.json().catch(() => ({})) as { text?: string };
          const heard = (data.text || "").replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
          const followRef = url.searchParams.get("follow")?.match(/^(\d{1,3}):(\d{1,3})$/);
          const answer = followRef ? quranText.follow(heard, { surah: Number(followRef[1]), ayah: Number(followRef[2]) }) : quranText.find(heard, near);
          // What it heard and where it put it: the only way to tell a misheard take from a matching miss.
          if (!followRef) console.log(`[quran] listen ${answer.status}${answer.matches[0] ? ` ${answer.matches[0].surah}:${answer.matches[0].ayah}` : ""} (${(audio.length / 16000).toFixed(1)} s): ${heard || "(nothing)"}`);
          return sendJson(res, 200, { heard, ...answer });
        }
        const surahNotes = p.match(/^\/api\/quran\/surah\/(\d{1,3})\/notes$/);
        if (surahNotes && req.method === "GET") return sendJson(res, 200, { notes: quran.notes(user.login, surahNotes[1]) });
        const note = p.match(/^\/api\/quran\/notes\/(\d{1,3})\/(\d{1,3})$/);
        if (note && req.method === "PUT") return sendJson(res, 200, { note: quran.saveNote(user.login, note[1], note[2], await readBody(req)) });
        if (p === "/api/quran/notes" && req.method === "GET") return sendJson(res, 200, { notes: quran.allNotes(user.login) });
        if (p === "/api/quran/pin" && req.method === "PUT") return sendJson(res, 200, quran.savePin(user.login, await readBody(req)));
        if (p === "/api/quran/reader" && req.method === "PATCH") return sendJson(res, 200, quran.saveReader(user.login, await readBody(req)));
        return sendJson(res, 404, { error: "Quran action not found." });
      } catch (error) {
        if (error instanceof QuranError) return sendJson(res, error.status, { error: error.message });
        if (error instanceof SyntaxError) return sendJson(res, 400, { error: "Send valid JSON." });
        throw error;
      }
    }

    // ── Books (tools/books): the shelf, each book's EPUB, where he stopped, his notes ──
    if (p === "/api/books" || p.startsWith("/api/books/")) {
      try {
        if (p === "/api/books" && req.method === "GET") return sendJson(res, 200, books.overview(user.login));
        // A book is 200 to 600 KB; its URL carries its version, so it is
        // fetched once and then cached for a year.
        const file = p.match(/^\/api\/books\/([a-z0-9-]+)\.epub$/);
        if (file && req.method === "GET") {
          const full = bookShelf.file(file[1]!, user.login), book = bookShelf.book(file[1]!, user.login);
          if (!full || !book) return sendJson(res, 404, { error: "That book isn't on the shelf." });
          const { size } = await fs.stat(full);
          const cache = url.searchParams.get("v") === book.version ? "private, max-age=31536000, immutable" : "private, no-cache";
          res.writeHead(200, { "content-type": "application/epub+zip", "content-length": size, "cache-control": cache });
          createReadStream(full).pipe(res);
          return;
        }
        const spot = p.match(/^\/api\/books\/([a-z0-9-]+)\/spot$/);
        if (spot && req.method === "PUT") return sendJson(res, 200, { spot: books.saveSpot(user.login, spot[1]!, await readBody(req)) });
        const mark = p.match(/^\/api\/books\/([a-z0-9-]+)\/bookmark$/);
        if (mark && req.method === "PUT") return sendJson(res, 200, { bookmark: books.setBookmark(user.login, mark[1]!, await readBody(req)) });
        const notes = p.match(/^\/api\/books\/([a-z0-9-]+)\/notes$/);
        if (notes && req.method === "GET") return sendJson(res, 200, { notes: books.notes(user.login, notes[1]!) });
        if (notes && req.method === "POST") return sendJson(res, 200, { note: books.addNote(user.login, notes[1]!, await readBody(req)) });
        const note = p.match(/^\/api\/books\/([a-z0-9-]+)\/notes\/(\d+)$/);
        if (note && req.method === "PUT") return sendJson(res, 200, { note: books.updateNote(user.login, note[1]!, Number(note[2]), await readBody(req)) });
        if (note && req.method === "DELETE") { books.deleteNote(user.login, note[1]!, Number(note[2])); return sendJson(res, 200, { ok: true }); }
        return sendJson(res, 404, { error: "Books action not found." });
      } catch (error) {
        if (error instanceof BooksError) return sendJson(res, error.status, { error: error.message });
        if (error instanceof SyntaxError) return sendJson(res, 400, { error: "Send valid JSON." });
        throw error;
      }
    }

    // ── Lap Book (tools/lapbook): picture books, a picture and a recorded word a card ──
    if (p === "/api/lapbook/books" && req.method === "GET") return sendJson(res, 200, { books: lapShelf.list() });
    if (p.startsWith("/api/lapbook/") && req.method === "GET") {
      // A card's picture (about 22 KB) or word (about 8 KB). The URL carries the
      // card's version, so each file is fetched once and cached for a year.
      const m = p.match(/^\/api\/lapbook\/([a-z0-9-]+)\/(cards|audio)\/([a-z0-9_-]+)\.(webp|mp3)$/);
      const file = m ? lapShelf.file(m[1]!, m[2]!, m[3]!, m[4]!) : null;
      const info = file ? await fs.stat(file.path).catch(() => null) : null;
      if (!file || !info?.isFile()) return sendJson(res, 404, { error: "That card isn't in the lap book." });
      const cache = file.version && url.searchParams.get("v") === file.version ? "private, max-age=31536000, immutable" : "private, no-cache";
      res.writeHead(200, { "content-type": file.type, "content-length": info.size, "cache-control": cache });
      createReadStream(file.path).pipe(res);
      return;
    }

    // ── Tools registry ─────────────────────────────────────────────────────
    // Discovery endpoint — what tools are installed in this Mana? Surfaces
    // tool.json manifests so the client/agents can introspect the system.
    if (req.method === "GET" && p === "/api/tools") {
      // Placement-resolved view: manifest defaults overlaid with tool_prefs.
      return sendJson(res, 200, { tools: listToolsEffective() });
    }
    // A drag saves the whole order atomically, never a partial series of PATCHes.
    if (req.method === "POST" && p === "/api/tools/order") {
      const body = await readBody(req);
      const names = body.names;
      if (!Array.isArray(names) || !names.length || names.length > 200 ||
          names.some(name => typeof name !== "string" || !getTool(name)) || new Set(names).size !== names.length) {
        return sendJson(res, 400, { error: "names must be unique installed tools" });
      }
      db.transaction(() => names.forEach((name, order) => setToolPlacement(name, undefined, order)))();
      return sendJson(res, 200, { ok: true });
    }
    const toolGet = p.match(/^\/api\/tools\/([\w-]+)$/);
    if (req.method === "GET" && toolGet && toolGet[1]) {
      const t = getTool(toolGet[1]);
      if (!t) return sendJson(res, 404, { error: "tool not found" });
      return sendJson(res, 200, { tool: t });
    }
    // Set a tool's live placement (cockpit ↔ standalone) and/or grid order.
    const toolPatch = p.match(/^\/api\/tools\/([\w-]+)$/);
    if (req.method === "PATCH" && toolPatch && toolPatch[1]) {
      const name = toolPatch[1];
      if (!getTool(name)) return sendJson(res, 404, { error: "tool not found" });
      const body = await readBody(req);
      const placement = body.placement === undefined ? undefined : String(body.placement);
      if (placement !== undefined && placement !== "cockpit" && placement !== "standalone") {
        return sendJson(res, 400, { error: "placement must be cockpit or standalone" });
      }
      const order = body.order === undefined ? undefined : Number(body.order);
      if (order !== undefined && !Number.isFinite(order)) {
        return sendJson(res, 400, { error: "order must be a number" });
      }
      setToolPlacement(name, placement, order);
      return sendJson(res, 200, { ok: true });
    }

    // ── The office's room (lib/office.ts): its floor plan and settings; the newsroom extension has the rest ──

    // ── Extensions (lib/extensions.ts): the owner's own apps answer their routes here ──
    if (await routeExtensions({ req, res, url, path: p, user, sendJson, readBody })) return;

    // ── Notifications (the shared bell primitive) ──────────────────────────
    // GET runs the derived producers first (idempotent), then returns the
    // user's live notifications + unread count. Per-kind mute lives in
    // settings under `user:<login>:notif.<kind>.enabled` (default on).
    if (req.method === "GET" && p === "/api/notifications") {
      runProducers();
      const muted = mutedNotificationKinds(user.login);
      return sendJson(res, 200, { notifications: listNotifications(muted).map(presentNotification), unread: countUnreadNotifications(muted) });
    }
    const notifIdMatch = p.match(/^\/api\/notifications\/(\d+)\/(read|dismiss)$/);
    if (req.method === "POST" && notifIdMatch && notifIdMatch[1]) {
      const id = Number(notifIdMatch[1]);
      const ok = notifIdMatch[2] === "read" ? markNotificationRead(id) : dismissNotification(id);
      return sendJson(res, 200, { ok });
    }
    // He pressed the card's one action: the card is done, and a hand-off goes
    // to that agent's inbox (lib/notifications.ts). The page does the navigating.
    const notifActMatch = p.match(/^\/api\/notifications\/(\d+)\/act$/);
    if (req.method === "POST" && notifActMatch && notifActMatch[1]) {
      return sendJson(res, 200, actOnNotification(Number(notifActMatch[1])));
    }
    if (req.method === "POST" && p === "/api/notifications/read-all") {
      return sendJson(res, 200, { ok: true, count: markAllNotificationsRead() });
    }
    // Clear all, server-side: every live visible card, not just the page the
    // client loaded (it only ever sees 50).
    if (req.method === "POST" && p === "/api/notifications/dismiss-all") {
      return sendJson(res, 200, { ok: true, count: dismissAllNotifications(mutedNotificationKinds(user.login)) });
    }
    // Create a notification. The write path for agents (MCP post_notification,
    // scheduled agents in dashboard/agents/) so they stay off the DB file.
    // With dedupKey, a live card with the same key wins and nothing is added.
    if (req.method === "POST" && p === "/api/notifications") {
      const body = await readBody(req);
      const title = String(body.title || "").trim();
      if (!title) return sendJson(res, 400, { error: "title required" });
      const kind = String(body.kind || "agent-report").trim();
      if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(kind)) return sendJson(res, 400, { error: "kind must be a lowercase slug" });
      const parsed = parseNotificationAction(body.action);
      if ("error" in parsed) return sendJson(res, 400, { error: parsed.error });
      const action = parsed.action;
      const id = notify({
        source: String(body.source || "agent").trim().slice(0, 48) || "agent",
        kind,
        title: title.slice(0, 200),
        body: body.body != null ? String(body.body).slice(0, 4000) : null,
        action,
        dedupKey: body.dedupKey ? String(body.dedupKey).slice(0, 200) : null,
      });
      return sendJson(res, 200, { ok: true, id, duplicate: id === 0 });
    }
    // The Settings → Notifications toggles + this user's state. One row per
    // group, keyed by group id in `kind`. Default-on: a group is off only when
    // every kind in it is explicitly "false".
    if (req.method === "GET" && p === "/api/notifications/kinds") {
      const settings = allSettings();
      const kinds = NOTIFICATION_GROUPS.map((g) => ({
        kind: g.id,
        label: g.label,
        description: g.description,
        enabled: !g.kinds.every((k) => settings[`user:${user.login}:notif.${k}.enabled`] === "false"),
      }));
      return sendJson(res, 200, { kinds });
    }
    // Mute/unmute for this user. A group id sets every kind in the group; a
    // bare kind slug sets just that kind.
    if (req.method === "POST" && p === "/api/notifications/mute") {
      const body = await readBody(req);
      const kind = String(body.kind || "").trim();
      if (!kind) return sendJson(res, 400, { error: "kind required" });
      const enabled = !(body.enabled === false || body.enabled === "false" || body.enabled === 0);
      const group = NOTIFICATION_GROUPS.find((g) => g.id === kind);
      for (const k of group ? group.kinds : [kind]) {
        setSetting(`user:${user.login}:notif.${k}.enabled`, enabled ? "true" : "false");
      }
      return sendJson(res, 200, { ok: true, kind, enabled });
    }

    // ── Office (tool: tools/office/, private/owner) ────────────────────────
    // A per-user catalog of the apps the owner builds. Scoped by user_login like
    // goals, so each query only sees the caller's own apps.
    // Icons are stored as base64 data URLs (sync-portfolio and manual upload).
    // Inlining them made /api/office ~2.1MB of its 3MB, re-sent on every 15s
    // office poll. The JSON carries /api/office/:id/icon?v=<hash> instead and
    // the bytes are cached for good (the hash changes when the icon does), the
    // same pattern as Circle photos.
    const officeIconRef = (id: number, icon: string | null): string | null => {
      if (!icon || !icon.startsWith("data:")) return icon;
      const v = createHash("sha1").update(icon).digest("hex").slice(0, 12);
      return `/api/office/${id}/icon?v=${v}`;
    };
    const officeIconM = p.match(/^\/api\/office\/(\d+)\/icon$/);
    if (req.method === "GET" && officeIconM && officeIconM[1]) {
      const icon = getOfficeAppIcon(Number(officeIconM[1]));
      const m = icon ? /^data:([^;,]+)((?:;[^;,]*)*?)(;base64)?,(.*)$/s.exec(icon) : null;
      if (!m) return sendJson(res, 404, { error: "no icon" });
      const bytes = m[3] ? Buffer.from(m[4]!, "base64") : Buffer.from(decodeURIComponent(m[4]!), "utf8");
      return send(res, 200, bytes, {
        "content-type": m[1]!,
        "content-length": bytes.length,
        "cache-control": "private, max-age=31536000, immutable",
        // SVGs are attacker-shaped markup if opened directly; never run their scripts.
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        "x-content-type-options": "nosniff",
      });
    }
    // docs is stored as a JSON string; hand the client a parsed array. With
    // lean, each doc keeps its filename and dates but drops its content (~840KB across
    // the catalog): the floor and list never show doc text, and the detail view
    // fetches one app's docs from /api/office/:id when it opens. Agents (MCP,
    // sync-portfolio, the dispatcher) call without lean and get it all.
    const officeOut = (a: OfficeAppRow, lean: boolean) => {
      let docs: unknown = null;
      if (a.docs) { try { docs = JSON.parse(a.docs); } catch {} }
      if (lean && Array.isArray(docs)) {
        docs = docs.map((d: unknown) => {
          if (!d || typeof d !== "object") return d;
          const { file, updatedAt, capturedAt } = d as { file?: unknown; updatedAt?: unknown; capturedAt?: unknown };
          return { file, updatedAt, capturedAt };
        });
      }
      return { ...a, icon: officeIconRef(a.id, a.icon), docs };
    };
    if (req.method === "GET" && p === "/api/office") {
      const status = url.searchParams.get("status");
      const rows = isOfficeStatus(status) ? listOfficeApps(status) : listOfficeApps();
      const lean = url.searchParams.get("lean") === "1";
      return sendJson(res, 200, { apps: rows.map((a) => officeOut(a, lean)) });
    }
    const offGetM = p.match(/^\/api\/office\/(\d+)$/);
    if (req.method === "GET" && offGetM && offGetM[1]) {
      const id = Number(offGetM[1]);
      const row = listOfficeApps().find((a) => a.id === id);
      if (!row) return sendJson(res, 404, { error: "not found" });
      return sendJson(res, 200, { app: officeOut(row, false) });
    }
    if (req.method === "POST" && p === "/api/office") {
      // Larger cap: app icons are inlined as base64 data URLs by sync-portfolio.
      const body = await readBody(req, 2 * 1024 * 1024);
      const name = String(body.name || "").trim();
      if (!name) return sendJson(res, 400, { error: "name is required" });
      const str = (v: unknown) => (v != null && String(v).trim() ? String(v).trim() : null);
      const id = createOfficeApp({
        name,
        path: str(body.path),
        purpose: str(body.purpose),
        goal: str(body.goal),
        stack: str(body.stack),
        repo: str(body.repo),
        icon: str(body.icon),
        docs: Array.isArray(body.docs) ? JSON.stringify(body.docs) : null,
        shares: str(body.shares),
        status: isOfficeStatus(body.status) ? body.status : undefined,
      });
      return sendJson(res, 200, { id });
    }
    const offm = p.match(/^\/api\/office\/(\d+)$/);
    if (req.method === "PATCH" && offm && offm[1]) {
      const id = Number(offm[1]);
      // Larger cap: app icons are inlined as base64 data URLs by sync-portfolio.
      const body = await readBody(req, 2 * 1024 * 1024);
      const patch: Record<string, string | null> = {};
      for (const k of ["name", "path", "purpose", "goal", "stack", "repo", "icon", "shares"] as const) {
        if (k in body) patch[k] = body[k] == null ? null : String(body[k]);
      }
      if ("backups" in body) {
        try { patch.backups = body.backups == null ? null : JSON.stringify(parseBackups(body.backups)); }
        catch (e) { return sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) }); }
      }
      if ("docs" in body) patch.docs = Array.isArray(body.docs) ? JSON.stringify(body.docs) : null;
      if ("status" in body) {
        if (!isOfficeStatus(body.status)) return sendJson(res, 400, { error: "invalid status" });
        patch.status = body.status;
      }
      if (Object.keys(patch).length) patchOfficeApp(id, patch);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && offm && offm[1]) {
      deleteOfficeApp(Number(offm[1]));
      return sendJson(res, 200, { ok: true });
    }
    // ── Projects (the pane above): each app's State block and unread handoffs (lib/projects.ts) ──
    if (req.method === "GET" && (p === "/api/projects" || p === "/api/projects/detail")) {
      if (user.role !== "owner") return sendJson(res, 403, { error: "owner only" });
      const apps = listOfficeApps().map((a) => ({ id: a.id, name: a.name, status: a.status, purpose: a.purpose, icon: officeIconRef(a.id, a.icon), path: a.path, repo: a.repo }));
      if (p === "/api/projects") return sendJson(res, 200, await listProjects({ vaultRoot: VAULT_ROOT, apps, unread: listAgentMessages({ unreadOnly: true }) }));
      const detail = await projectDetail({ vaultRoot: VAULT_ROOT, apps, messages: listAgentMessages(), key: url.searchParams.get("key") || "" });
      if (!detail) return sendJson(res, 404, { error: "no such project" });
      const appId = /^app:(\d+)$/.exec(detail.key)?.[1];
      const row = appId ? listOfficeApps().find((a) => a.id === Number(appId)) : undefined;
      detail.backups = backupHealth(readBackups(row?.backups), { job: jobRecord });
      return sendJson(res, 200, detail);
    }

    // ── WhatsApp (tool: tools/whatsapp/, owner only): the watcher, its chats, activity and drafts ──
    // The watcher listens on the Pro's loopback and keeps its files in ~/.mana/whatsapp; these carry both into
    // the WhatsApp panel. Owner through a signed-in door (Tailscale or the Cloudflare door) or dev on this Mac,
    // never the loopback owner fallback: the screenshot shows his chats (lib/whatsapp.ts). Dev mode keeps its
    // copy of the folder in the sandbox next to the vault, so an edit there never lands in a real one, and talks
    // to dev's copy of the watcher (scripts/dev/up.sh), whose log is in that folder.
    // Mana's own WhatsApp account: the same routes over its own watcher and folder.
    const manaWa = manaRequest(url, { home: whatsappHome(), port: WHATSAPP_PORT, dev: DEV });
    if (manaWa) {
      const { url: as, ...account } = manaWa;
      if (as.pathname.startsWith("/api/whatsapp/dashboard")) return routeWhatsappDashboard(req, res, as, { role: user.role, dev: DEV, sendJson, home: account.home });
      return routeWhatsapp(req, res, as, { role: user.role, login: user.login, dev: DEV, sendJson, owner: OWNER.firstName, apps: listOfficeApps, ...account });
    }
    // One WhatsApp chat's settings, { chat, instructions?, replies?: "off"|"suggest"|"live", voice?: "me"|"everyone" }, from the page or
    // from Mana's own tools in the owner's chat with it (the cockpit token). Answers what Mana does in the chat now, in lines.
    if (req.method === "PATCH" && p === "/api/whatsapp/chat") return routeWhatsapp(req, res, url, { role: user.role, login: user.login, dev: DEV, sendJson, port: WHATSAPP_PORT, home: whatsappHome(), apps: listOfficeApps, mana: tokenMatches(OWNER.cockpitToken, req.headers[TOKEN_HEADER]), watcher: fromWatcher({ home: whatsappHome(), fromHere: isFromThisMachine(req.socket.remoteAddress) }, req.headers) });
    if (p.startsWith("/api/whatsapp/")) {
      const home = whatsappHome();
      // What Claude may do for a chat, done for the watcher: a task in the owner's week, a note with its plan; what the
      // watcher couldn't do, as a card in his Notifications; and an answer to what he wrote to Mana in his own chat. Only
      // the watcher, by WA_COCKPIT_SECRET, never a signed-in browser (lib/whatsapp-actions.ts).
      if (p.startsWith("/api/whatsapp/actions/")) {
        const cardsChanged = () => publishLive(OWNER_LOGIN, { type: "change", scope: "notifications", origin: null });
        return routeWhatsappActions(req, res, url, {
          home, fromHere: isFromThisMachine(req.socket.remoteAddress), sendJson,
          addTask: (title, words) => runAsUser(OWNER_LOGIN, () => {
            const id = Number(createWeeklyCommitment({ week: isoWeek(), title }));
            fileUnassignedCommitment(id, words);
            publishLive(OWNER_LOGIN, { type: "change", scope: "week", origin: null });
            return id;
          }),
          createNote: ownerNotes.createNote,
          appendNote: ownerNotes.appendNote,
          notify: (card) => runAsUser(OWNER_LOGIN, () => {
            const id = notify({ source: "whatsapp", kind: "whatsapp", ...card });
            if (id) cardsChanged();
            return id;
          }),
          clear: (prefix) => runAsUser(OWNER_LOGIN, () => {
            const n = retireNotifications([prefix]);
            if (n) cardsChanged();
            return n;
          }),
          // Open tabs show what was said there.
          assistant: (ask) => whatsappAssistant(ask).finally(() => publishLive(OWNER_LOGIN, { type: "change", scope: "chat", origin: null })),
        });
      }
      // The Dashboard pane: what the setup did and what waits for the owner, counted from the same folder, and its
      // Dismiss on a failed send, remembered in that folder.
      if (p === "/api/whatsapp/dashboard" || p === "/api/whatsapp/dashboard/dismiss") return routeWhatsappDashboard(req, res, url, { role: user.role, dev: DEV, sendJson, home });
      return routeWhatsapp(req, res, url, { role: user.role, login: user.login, dev: DEV, sendJson, port: WHATSAPP_PORT, home, owner: OWNER.firstName, apps: listOfficeApps, logFile: DEV ? path.join(home, "watcher.log") : undefined });
    }

    // ── Inbox (tool: tools/inbox/, private/owner) — agent message bus ──────
    // Agents hand off context through Mana instead of the owner relaying it.
    // Addresses are office app/repo names. Distinct from chat /api/threads.
    if (req.method === "GET" && p === "/api/inbox") {
      const to = url.searchParams.get("to") || undefined;
      const from = url.searchParams.get("from") || undefined;
      const agent = url.searchParams.get("agent") || undefined;
      const unreadOnly = url.searchParams.get("unread") === "1";
      const messages = listAgentMessages({ to, from, agent, unreadOnly });
      // Bodies are ~700KB across the whole history and the cockpit only shows
      // one when a message is expanded, so its lists ask for lean=1 (no body)
      // and fetch /api/inbox/:id on open. Agents (MCP, dispatcher) omit lean
      // and still get bodies.
      if (url.searchParams.get("lean") === "1") {
        return sendJson(res, 200, { messages: messages.map(({ body: _b, ...m }) => m) });
      }
      return sendJson(res, 200, { messages });
    }
    const inbGetM = p.match(/^\/api\/inbox\/(\d+)$/);
    if (req.method === "GET" && inbGetM && inbGetM[1]) {
      const message = getAgentMessage(Number(inbGetM[1]));
      if (!message) return sendJson(res, 404, { error: "not found" });
      return sendJson(res, 200, { message });
    }
    if (req.method === "POST" && p === "/api/inbox") {
      const body = await readBody(req);
      const from = String(body.from || "").trim();
      const to = String(body.to || "").trim();
      const text = String(body.body || "");
      if (!from || !to || !text.trim()) return sendJson(res, 400, { error: "from, to, body are required" });
      if (body.kind != null && !isHandoffKind(body.kind)) return sendJson(res, 400, { error: "kind is fix or fyi" });
      const id = sendAgentMessage({ from, to, subject: body.subject != null ? String(body.subject) : null, body: text, kind: isHandoffKind(body.kind) ? body.kind : "fix" });
      return sendJson(res, 200, { id });
    }
    const inbm = p.match(/^\/api\/inbox\/(\d+)\/read$/);
    if (req.method === "POST" && inbm && inbm[1]) {
      markAgentMessageRead(Number(inbm[1]));
      return sendJson(res, 200, { ok: true });
    }

    // ── Bus activity (the dispatcher's window) ─────────────────────────────
    // The bus dispatcher runs on the Air every 5 min, spawning read-only
    // headless agents to answer unread mail. It writes two files into the
    // shared vault's .mana/inbox/: dispatch-state.json (spawn history +
    // per-message attempt counts) and dispatch.log (one line per
    // SPAWN/DONE/CAP/QUARANTINE). Both are reachable from the Pro over the
    // same NFS mount. This endpoint parses
    // them into a structured feed so the cockpit's Agents tab can show what
    // the bus has been doing without anyone tailing a log by hand.
    if (req.method === "GET" && p === "/api/bus/activity") {
      const stateFile = appDataPath(VAULT_ROOT, "inboxState");
      const logFile = appDataPath(VAULT_ROOT, "inboxLog");

      // Spawn history (last 24h, the dispatcher already prunes older).
      let spawns: Array<{ at: number; to: string; ids: number[] }> = [];
      let quarantined: Array<{ id: string; attempts: number }> = [];
      try {
        const st = JSON.parse(await fs.readFile(stateFile, "utf8")) as {
          messages?: Record<string, { attempts?: number; quarantineLogged?: boolean }>;
          spawns?: Array<{ at: number; to: string; ids: number[] }>;
        };
        spawns = (st.spawns || []).slice().sort((a, b) => b.at - a.at);
        quarantined = Object.entries(st.messages || {})
          .filter(([, m]) => (m.attempts || 0) >= 3)
          .map(([id, m]) => ({ id, attempts: m.attempts || 0 }));
      } catch {
        // No state file yet (dispatcher never ran) — leave defaults.
      }

      // Parse the tail of the log into events. Lines look like:
      //   2026-06-12T00:27:44.107Z SPAWN acme @ /path (msgs 38)
      //   2026-06-12T00:30:27.357Z DONE acme exit=0 | <output tail>
      //   2026-06-12T01:08:37.637Z CAP hit (6/6 spawns ...) — deferring ...
      //   2026-06-12T...Z QUARANTINE msg 12 (a → b) after 3 attempts ...
      type BusEvent = { ts: number; kind: string; to: string | null; detail: string };
      const events: BusEvent[] = [];
      try {
        const raw = await fs.readFile(logFile, "utf8");
        const lines = raw.split("\n").filter(Boolean).slice(-120);
        for (const line of lines) {
          const sp = line.indexOf(" ");
          if (sp < 0) continue;
          const ts = Date.parse(line.slice(0, sp));
          if (Number.isNaN(ts)) continue;
          const rest = line.slice(sp + 1);
          const word = rest.split(/[\s]/, 1)[0] || "";
          const kind = ["SPAWN", "DONE", "CAP", "QUARANTINE", "SKIP", "ERROR"].includes(word) ? word : "INFO";
          const m = rest.match(/^(?:SPAWN|DONE|SKIP)\s+(\S+)/);
          events.push({ ts, kind, to: m?.[1] ?? null, detail: rest });
        }
      } catch {
        // No log yet.
      }
      events.reverse(); // newest first

      // "Live" heuristic: a SPAWN whose matching DONE hasn't been logged yet.
      // We scan chronologically and track repos with an open spawn.
      const open = new Set<string>();
      for (const e of events.slice().reverse()) {
        if (e.kind === "SPAWN" && e.to) open.add(e.to);
        else if (e.kind === "DONE" && e.to) open.delete(e.to);
      }
      const lastEvent = events[0];
      // The dispatcher ticks every 5 min; if the newest event is older than
      // ~12 min the daemon is likely stopped, not just idle between ticks.
      const lastTickAt = lastEvent ? lastEvent.ts : null;
      const stale = lastTickAt != null && Date.now() - lastTickAt > 12 * 60 * 1000;

      // Paused on purpose vs. genuinely stopped: the daemon still ticks every
      // 5 min but honours a PAUSED sentinel (spawns nothing while it exists).
      // Without this the cockpit can't tell "deliberately off" from "dead" and
      // mislabels a paused loop as "asleep".
      let paused = false;
      try { await fs.access(appDataPath(VAULT_ROOT, "inboxPaused")); paused = true; } catch {}

      // Correlate each handled message back to the run that handled it, so the
      // inbox can show "answered by an agent in 84s" on a message without the
      // client re-deriving it. The dispatcher spawns one agent per recipient
      // that may batch several messages, so a run maps to every id in its
      // ids[]. We pair each spawn with its DONE event (same recipient, first
      // DONE after the spawn within the 7-min spawn timeout) to recover the
      // duration, exit code, and the agent's own summary tail.
      const handled: Record<string, {
        at: number; to: string; batchedWith: number[];
        durationMs: number | null; exit: number | null; summary: string | null;
      }> = {};
      for (const sp of spawns) { // newest-first, so a retried msg keeps its latest run
        const done = events.find(
          (e) => e.kind === "DONE" && e.to === sp.to && e.ts >= sp.at && e.ts - sp.at < 7 * 60 * 1000,
        );
        const exitM = done?.detail.match(/exit=(-?\d+)/);
        const bar = done ? done.detail.indexOf(" | ") : -1;
        const summary = done && bar >= 0 ? done.detail.slice(bar + 3) : null;
        for (const id of sp.ids) {
          if (handled[id]) continue;
          handled[id] = {
            at: sp.at,
            to: sp.to,
            batchedWith: sp.ids.filter((x) => x !== id),
            durationMs: done ? done.ts - sp.at : null,
            exit: exitM ? Number(exitM[1]) : null,
            summary,
          };
        }
      }

      return sendJson(res, 200, {
        live: Array.from(open),
        lastTickAt,
        stale,
        paused,
        spawns: spawns.slice(0, 40),
        quarantined,
        events: events.slice(0, 60),
        handled,
      });
    }

    // ── Pause / resume the bus dispatcher ──────────────────────────────────
    // Flip the autonomous loop on/off from the cockpit (phone included) by
    // toggling the PAUSED sentinel the daemon checks each tick — no SSH.
    // Body: { paused: boolean }. Omitting paused defaults to pausing.
    if (req.method === "POST" && p === "/api/bus/pause") {
      const body = await readBody(req).catch(() => ({} as Record<string, unknown>));
      const wantPaused = body.paused !== false;
      const pausedFile = appDataPath(VAULT_ROOT, "inboxPaused");
      try {
        if (wantPaused) {
          await fs.mkdir(path.dirname(pausedFile), { recursive: true, mode: 0o700 });
          await fs.writeFile(
            pausedFile,
            `Bus dispatcher paused from the cockpit on ${new Date().toISOString()}.\n` +
              `While this file exists, dispatch.mjs spawns no agents (no autonomous bus chatter).\n` +
              `To resume: use the cockpit, or delete this file (rm ${APP_DATA.inboxPaused} in the vault).\n`,
          );
        } else {
          await fs.rm(pausedFile, { force: true });
        }
        return sendJson(res, 200, { ok: true, paused: wantPaused });
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: String(e) });
      }
    }

    // ── Grocery (tool: tools/grocery/, shared mode) ────────────────────────
    // Shared = no user_login filtering. Everyone in the owner's household sees the same
    // grocery list. added_by is recorded for coordination, not for scoping.
    if (req.method === "GET" && p === "/api/grocery") {
      const status = url.searchParams.get("status");
      const valid = status === "shopping" || status === "pantry" || status === "used";
      const listParam = url.searchParams.get("list");
      const list: "grocery" | "buy" = listParam === "buy" ? "buy" : "grocery";
      const items = valid ? listGrocery(status as "shopping" | "pantry" | "used", list) : listGrocery(undefined, list);
      return sendJson(res, 200, { items, lastEditedAt: groceryLastEditedAt(list) });
    }
    if (req.method === "POST" && p === "/api/grocery") {
      const body = await readBody(req);
      const name = String(body.name || "").trim();
      if (!name) return sendJson(res, 400, { error: "name is required" });
      const me = userFromRequest(req);
      const id = createGroceryItem({
        name,
        quantity: body.quantity != null ? String(body.quantity).trim() || null : null,
        category: body.category != null ? String(body.category).trim() || null : null,
        notes: body.notes != null ? String(body.notes).trim() || null : null,
        addedBy: me.login,
        list: body.list === "buy" ? "buy" : "grocery",
      });
      // If the keyword map couldn't guess an emoji, let the LLM pass fill it in.
      scheduleGroceryEmojiFill();
      return sendJson(res, 200, { id });
    }
    const grm = p.match(/^\/api\/grocery\/(\d+)$/);
    if (req.method === "PATCH" && grm && grm[1]) {
      const id = Number(grm[1]);
      const body = await readBody(req);
      // status changes use setGroceryStatus to stamp bought_at/used_at.
      if (typeof body.status === "string" && ["shopping", "pantry", "used"].includes(body.status)) {
        setGroceryStatus(id, body.status as "shopping" | "pantry" | "used");
        // Entering the pantry without a shelf life → auto-estimate it.
        if (body.status === "pantry") scheduleShelfLifeEstimate();
      }
      const patch: { name?: string; quantity?: string | null; category?: string | null; notes?: string | null; shelf_life_days?: number | null; emoji?: string | null } = {};
      if (typeof body.name === "string") patch.name = body.name;
      if ("quantity" in body) patch.quantity = body.quantity == null ? null : String(body.quantity);
      if ("category" in body) patch.category = body.category == null ? null : String(body.category);
      if ("notes" in body) patch.notes = body.notes == null ? null : String(body.notes);
      if ("shelf_life_days" in body) patch.shelf_life_days = body.shelf_life_days == null ? null : Number(body.shelf_life_days);
      // emoji: explicit value from the icon palette wins (string to set, null to clear).
      if ("emoji" in body) patch.emoji = body.emoji == null ? null : String(body.emoji);
      if (Object.keys(patch).length) patchGroceryItem(id, patch);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && grm && grm[1]) {
      deleteGroceryItem(Number(grm[1]));
      return sendJson(res, 200, { ok: true });
    }
    const grReorderM = p.match(/^\/api\/grocery\/(\d+)\/reorder$/);
    if (req.method === "POST" && grReorderM && grReorderM[1]) {
      const body = await readBody(req);
      const idx = Number(body.targetIndex);
      if (!Number.isFinite(idx)) return sendJson(res, 400, { error: "targetIndex required" });
      reorderGrocery(Number(grReorderM[1]), idx);
      return sendJson(res, 200, { ok: true });
    }

    const practiceRoute = p.match(/^\/api\/learn\/practice(?:\/(\d+))?$/);
    if (practiceRoute && (req.method === "GET" || req.method === "POST")) {
      const id = practiceRoute[1] == null ? null : Number(practiceRoute[1]);
      try {
        if (req.method === "GET") return sendJson(res, 200, id == null ? { sessions: listPractice() } : getPractice(id));
        if (!members.aiAllowed(user.login)) return sendJson(res, 403, { error: "AI practice is off for your account." });
        const body = await readBody(req, 32 * 1024);
        return sendJson(res, 200, id == null ? await startPractice(body) : await reviewPractice(id, body));
      } catch (error) {
        if (error instanceof PracticeError) return sendJson(res, error.status, { error: error.message });
        throw error;
      }
    }

    // ── Learn quests (tool: tools/learn/, PRIVATE per-user) ────────────────
    // Every db helper scopes to currentUser() (the route wrapper's runAsUser),
    // so each user only ever sees their own quests. One GET returns everything:
    // quests with their steps, plus the journal. A user's learn data is small.
    if (req.method === "GET" && p === "/api/learn") {
      const quests = listLearnSkills(url.searchParams.get("archived") === "1");
      const steps = listLearnLessons();
      const sBy = new Map<number, typeof steps>();
      for (const s of steps) (sBy.get(s.skill_id) ?? sBy.set(s.skill_id, []).get(s.skill_id)!).push(s);
      return sendJson(res, 200, {
        quests: quests.map((q) => ({ ...q, steps: sBy.get(q.id) ?? [] })),
        journal: listLearnJournal(40),
      });
    }
    if (req.method === "POST" && p === "/api/learn/quests") {
      const body = await readBody(req);
      const topic = String(body.topic || "").trim();
      if (!topic) return sendJson(res, 400, { error: "topic is required" });
      const running = activeLearnSkill();
      if (running) return sendJson(res, 409, { error: `One quest at a time. Ship or shelve "${running.topic}" first.`, activeId: running.id });
      const id = createLearnSkill({
        topic,
        mission: body.mission != null ? String(body.mission) : null,
        known: body.known != null ? String(body.known) : null,
        success: body.success != null ? String(body.success) : null,
        weeks: body.weeks != null ? Number(body.weeks) : null,
      });
      addLearnJournal({ skillId: id, kind: "started", text: `Quest started: ${topic}` });
      scheduleLearnPathFill(id, currentUser());
      return sendJson(res, 200, { id });
    }
    const learnQ = p.match(/^\/api\/learn\/quests\/(\d+)$/);
    if (req.method === "PATCH" && learnQ && learnQ[1]) {
      const id = Number(learnQ[1]);
      const body = await readBody(req);
      const patch: Parameters<typeof patchLearnSkill>[1] = {};
      for (const k of ["mission", "known", "success", "emoji", "why"] as const) {
        if (k in body) patch[k] = body[k] == null ? null : String(body[k]);
      }
      // topic is NOT NULL — only a real string replaces it.
      if (typeof body.topic === "string" && body.topic.trim()) patch.topic = body.topic.trim();
      if (body.weeks != null && Number.isFinite(Number(body.weeks))) patch.weeks = Number(body.weeks);
      if (typeof body.status === "string" && ["active", "done", "archived"].includes(body.status)) {
        patch.status = body.status as "active" | "done" | "archived";
      }
      if (!Object.keys(patch).length) return sendJson(res, 400, { error: "nothing to update" });
      if (patch.status === "active") {
        const running = activeLearnSkill();
        if (running && running.id !== id) return sendJson(res, 409, { error: `One quest at a time. Ship or shelve "${running.topic}" first.`, activeId: running.id });
      }
      if (!patchLearnSkill(id, patch)) return sendJson(res, 404, { error: "quest not found" });
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && learnQ && learnQ[1]) {
      if (!deleteLearnSkill(Number(learnQ[1]))) return sendJson(res, 404, { error: "quest not found" });
      return sendJson(res, 200, { ok: true });
    }
    const learnQAct = p.match(/^\/api\/learn\/quests\/(\d+)\/(regen|ship|shelve)$/);
    if (req.method === "POST" && learnQAct && learnQAct[1] && learnQAct[2]) {
      const id = Number(learnQAct[1]);
      if (!getLearnSkill(id)) return sendJson(res, 404, { error: "quest not found" });
      const body = await readBody(req);
      if (learnQAct[2] === "regen") {
        patchLearnSkill(id, { path_status: "pending" });
        scheduleLearnPathFill(id, currentUser());
      } else if (learnQAct[2] === "ship") {
        finishLearnSkill(id, "shipped", body.note != null ? String(body.note) : null);
      } else {
        const why = String(body.why || "").trim();
        if (!why) return sendJson(res, 400, { error: "say in one line why it's shelved" });
        finishLearnSkill(id, "shelved", why);
      }
      return sendJson(res, 200, { ok: true });
    }
    const learnS = p.match(/^\/api\/learn\/steps\/(\d+)$/);
    if (req.method === "PATCH" && learnS && learnS[1]) {
      const id = Number(learnS[1]);
      const body = await readBody(req);
      const hasStatus = typeof body.status === "string" && ["todo", "done", "skipped"].includes(body.status);
      if (hasStatus) {
        if (body.status === "done") {
          // A manual pass: the user vouches that the bar is met.
          if (!passLearnLesson(id, body.note != null ? String(body.note) : null).ok) return sendJson(res, 404, { error: "step not found" });
        } else {
          const note = "note" in body ? (body.note == null ? null : String(body.note)) : undefined;
          if (!setLearnLessonStatus(id, body.status as "todo" | "skipped", note)) return sendJson(res, 404, { error: "step not found" });
          if (body.status === "todo") patchLearnLesson(id, { verdict: null, verdict_note: null });
        }
      }
      const patch: Parameters<typeof patchLearnLesson>[1] = {};
      if (typeof body.title === "string" && body.title.trim()) patch.title = body.title.trim();
      if ("exercise" in body) patch.exercise = body.exercise == null ? null : String(body.exercise);
      if ("bar" in body) patch.bar = body.bar == null ? null : String(body.bar);
      if ("note" in body && !hasStatus) patch.note = body.note == null ? null : String(body.note);
      if (Object.keys(patch).length && !patchLearnLesson(id, patch)) return sendJson(res, 404, { error: "step not found" });
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && learnS && learnS[1]) {
      if (!deleteLearnLesson(Number(learnS[1]))) return sendJson(res, 404, { error: "step not found" });
      return sendJson(res, 200, { ok: true });
    }
    const learnSAct = p.match(/^\/api\/learn\/steps\/(\d+)\/(proof|pass|unblock)$/);
    if (req.method === "POST" && learnSAct && learnSAct[1] && learnSAct[2]) {
      const id = Number(learnSAct[1]);
      const step = getLearnLesson(id);
      if (!step) return sendJson(res, 404, { error: "step not found" });
      const body = await readBody(req);
      if (learnSAct[2] === "proof") {
        const text = String(body.text || "").trim();
        const link = body.url != null ? String(body.url).trim() : "";
        if (!text && !link) return sendJson(res, 400, { error: "say what the proof shows, or paste a link" });
        submitLearnProof(id, text || link, link || null);
        scheduleLearnJudge(id, currentUser());
        return sendJson(res, 200, { ok: true });
      }
      if (learnSAct[2] === "pass") {
        const r = passLearnLesson(id, body.note != null ? String(body.note) : null);
        return sendJson(res, 200, { ok: true, shipped: r.shipped });
      }
      const stuck = body.stuck != null ? String(body.stuck).trim() : "";
      patchLearnLesson(id, { stuck: stuck || null, scroll_status: "pending" });
      addLearnJournal({ skillId: step.skill_id, lessonId: id, kind: "unblock", text: `Asked for a scroll on: ${step.title}${stuck ? ` — ${stuck}` : ""}` });
      scheduleLearnScroll(id, currentUser());
      return sendJson(res, 200, { ok: true });
    }

    // ── Publisher (tool: tools/publisher/, owner only in v1) ────────────────
    if (p === "/api/publisher" || p.startsWith("/api/publisher/")) {
      const me = userFromRequest(req);
      if (me.role !== "owner") return sendJson(res, 403, { error: "owner only" });
      // An agent changed a post (the memory server sends x-mana-agent): open tabs
      // refetch now, so an open editor shows it instead of the stale text.
      if (req.method !== "GET" && req.headers["x-mana-agent"]) {
        setTimeout(() => publishLive(me.login, { type: "change", scope: "publisher", origin: null }), 300);
      }
      if (req.method === "GET" && p === "/api/publisher") {
        return sendJson(res, 200, {
          verticals: listPublisherVerticals(),
          drafts: listPublisherDrafts(),
          webhookConfigured: !!(getSetting("publisher.webhook_url") || "").trim(),
          linkedinConfigured: hasLinkedInToken(),
          generating: isPublisherGenerating() || isWriting(),
          draftError: draftError(),
          proofStats: proofStats(),
          sampleCount: sampleCount(),
          findingProof: isFindingProof(),
          ...imageJobs.snapshot(),
          improving: fixingIds(),
          linkedin: linkedInStatus(),
        });
      }
      // The posting leg (n8n webhook) lives in settings KV, shared across verticals.
      if (req.method === "PUT" && p === "/api/publisher/posting") {
        const body = await readBody(req);
        if ("webhookUrl" in body) setSetting("publisher.webhook_url", String(body.webhookUrl || ""));
        if ("webhookSecret" in body) setSetting("publisher.webhook_secret", String(body.webhookSecret || ""));
        // LinkedIn Member Post Analytics token (r_member_postAnalytics) — turns on
        // real impressions/reactions/comments auto-sync. Optional version override.
        if ("linkedinToken" in body) setSetting("publisher.linkedin_token", String(body.linkedinToken || ""));
        if ("linkedinVersion" in body && String(body.linkedinVersion || "").trim()) setSetting("publisher.linkedin_version", String(body.linkedinVersion).trim());
        return sendJson(res, 200, { ok: true });
      }
      const readVerticalPatch = (body: Record<string, unknown>): Parameters<typeof patchPublisherVertical>[1] => {
        const patch: Parameters<typeof patchPublisherVertical>[1] = {};
        for (const k of ["audience", "offer", "voice_samples", "proofs", "opinions", "cta", "extra", "goal", "image_style", "image_dna", "image_ref_url"] as const) {
          if (k in body) patch[k] = body[k] == null ? null : String(body[k]);
        }
        if ("image_enabled" in body) patch.image_enabled = body.image_enabled ? 1 : 0;
        if (typeof body.name === "string" && body.name.trim()) patch.name = body.name.trim();
        if (typeof body.language === "string" && /^[\p{L} +-]{2,30}$/u.test(body.language.trim())) patch.language = body.language.trim();
        if (typeof body.formality === "string" && ["du", "sie"].includes(body.formality)) patch.formality = body.formality;
        if (Number.isFinite(Number(body.posts_per_week))) patch.posts_per_week = Math.max(1, Math.min(7, Number(body.posts_per_week)));
        if (Number.isFinite(Number(body.draft_hour))) patch.draft_hour = Math.max(0, Math.min(23, Number(body.draft_hour)));
        if ("draft_days" in body) {
          // Sanitize to a comma list of unique weekday numbers 0-6; null/empty clears to default.
          const raw = body.draft_days == null ? "" : String(body.draft_days);
          const days = [...new Set(raw.split(",").map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))];
          patch.draft_days = days.length ? days.join(",") : null;
        }
        if ("enabled" in body) patch.enabled = body.enabled ? 1 : 0;
        return patch;
      };
      if (req.method === "POST" && p === "/api/publisher/verticals") {
        const body = await readBody(req);
        const name = String(body.name || "").trim();
        if (!name) return sendJson(res, 400, { error: "name is required" });
        const id = createPublisherVertical({ ...readVerticalPatch(body), name });
        return sendJson(res, 200, { id });
      }
      if (req.method === "PUT" && p === "/api/publisher/verticals/order") {
        const body = await readBody(req);
        const ids = Array.isArray(body.ids) ? (body.ids as unknown[]).map(Number).filter(Number.isFinite) : [];
        if (!ids.length) return sendJson(res, 400, { error: "ids required" });
        orderPublisherVerticals(ids);
        return sendJson(res, 200, { ok: true });
      }
      const pvm = p.match(/^\/api\/publisher\/verticals\/(\d+)$/);
      if (req.method === "PUT" && pvm && pvm[1]) {
        const body = await readBody(req);
        if (!patchPublisherVertical(Number(pvm[1]), readVerticalPatch(body))) {
          return sendJson(res, 404, { error: "vertical not found" });
        }
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === "DELETE" && pvm && pvm[1]) {
        const dropDrafts = url.searchParams.get("drafts") === "delete";
        if (!deletePublisherVertical(Number(pvm[1]), dropDrafts)) return sendJson(res, 404, { error: "vertical not found" });
        detachLibraryFromVertical(Number(pvm[1]));
        return sendJson(res, 200, { ok: true });
      }

      // ── Library: proof bank + voice samples (publisher-library.ts) ──────
      const readProofInput = (body: Record<string, unknown>): ProofInput => {
        const input: ProofInput = {};
        if ("vertical_id" in body) input.vertical_id = body.vertical_id == null || body.vertical_id === "" ? null : Number(body.vertical_id) || null;
        if (typeof body.kind === "string" && (PROOF_KINDS as string[]).includes(body.kind)) input.kind = body.kind as ProofKind;
        if (typeof body.title === "string") input.title = body.title.slice(0, 300);
        for (const k of ["detail", "source", "occurred_on"] as const) {
          if (k in body) input[k] = body[k] == null || String(body[k]).trim() === "" ? null : String(body[k]).trim().slice(0, 4000);
        }
        if ("shareable" in body) input.shareable = !!body.shareable;
        if (typeof body.status === "string" && ["suggested", "active", "dismissed"].includes(body.status)) input.status = body.status as ProofInput["status"];
        return input;
      };
      // ── LinkedIn connection (publisher-linkedin.ts) ──────────────────────
      if (req.method === "PUT" && p === "/api/publisher/linkedin/app") {
        const body = await readBody(req);
        const clientId = String(body.clientId || "").trim();
        if (!clientId) return sendJson(res, 400, { error: "Client ID is required" });
        saveLinkedInApp(clientId, typeof body.clientSecret === "string" ? body.clientSecret : undefined);
        return sendJson(res, 200, { linkedin: linkedInStatus() });
      }
      if (req.method === "DELETE" && p === "/api/publisher/linkedin") {
        disconnectLinkedIn();
        return sendJson(res, 200, { linkedin: linkedInStatus() });
      }
      if (req.method === "GET" && p === "/api/publisher/linkedin/connect") {
        try {
          res.writeHead(302, { Location: authorizeUrl() });
          return void res.end();
        } catch (e) {
          return send(res, 400, e instanceof Error ? e.message : String(e));
        }
      }
      if (req.method === "GET" && p === "/api/publisher/linkedin/callback") {
        const page = (title: string, text: string) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><body style="font:15px -apple-system,system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;line-height:1.5"><h2>${title}</h2><p>${text}</p><p><a href="/">Back to Mana</a></p></body>`;
        const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
        // LinkedIn sends error_description with HTML entities already in it.
        const unentity = (t: string) => t.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
        const err = unentity(url.searchParams.get("error_description") || url.searchParams.get("error") || "");
        res.setHeader("content-type", "text/html; charset=utf-8");
        if (err) {
          const hint = /scope/i.test(err)
            ? " Open your app on linkedin.com/developers, go to Products, and add both <b>Share on LinkedIn</b> and <b>Sign In with LinkedIn using OpenID Connect</b>. Then click Connect LinkedIn in Mana again."
            : "";
          return send(res, 400, page("LinkedIn didn't connect", `${esc(err)}.${hint}`));
        }
        try {
          const { name } = await completeConnect(url.searchParams.get("code") || "", url.searchParams.get("state") || "");
          return send(res, 200, page("LinkedIn connected", `Mana can post as ${esc(name)} now. The connection lasts 60 days; Mana reminds you before it runs out.`));
        } catch (e) {
          return send(res, 400, page("LinkedIn didn't connect", esc(e instanceof Error ? e.message : String(e))));
        }
      }

      // Results per topic, last 30 days, and what to write next
      // (publisher-insights.ts): the one place these numbers are computed.
      if (req.method === "GET" && p === "/api/publisher/insights") {
        const topic = Number(url.searchParams.get("topic"));
        const ids = listPublisherVerticals().map((v) => v.id).filter((id) => !(topic > 0) || id === topic);
        return sendJson(res, 200, { insights: publisherInsights(listPublisherDrafts(), 30, { topicIds: ids }) });
      }

      // Fabrication eval: runs here because the cockpit's claude CLI is logged in.
      if (req.method === "GET" && p === "/api/publisher/eval") {
        return sendJson(res, 200, { running: isEvaluating(), last: lastEval(DASHBOARD_ROOT) });
      }
      if (req.method === "POST" && p === "/api/publisher/eval") {
        if (isEvaluating()) return sendJson(res, 409, { error: "an eval is already running" });
        const body = await readBody(req);
        const runs = Math.max(1, Math.min(5, Number(body.runs) || 1));
        void runPublisherEval(DASHBOARD_ROOT, runs, (line) => console.log(`[publisher-eval] ${line}`));
        return sendJson(res, 202, { started: true, runs });
      }
      if (req.method === "GET" && p === "/api/publisher/proofs") {
        return sendJson(res, 200, { proofs: listProofs(), finding: isFindingProof(), lastFind: lastProofFind() });
      }
      if (req.method === "POST" && p === "/api/publisher/proofs") {
        const input = readProofInput(await readBody(req));
        if (!input.title?.trim()) return sendJson(res, 400, { error: "title is required" });
        return sendJson(res, 200, { id: createProof({ ...input, title: input.title, status: "active" }) });
      }
      if (req.method === "POST" && p === "/api/publisher/proofs/find") {
        const body = await readBody(req);
        const verticalId = body.verticalId == null ? null : Number(body.verticalId) || null;
        if (verticalId != null && !getPublisherVertical(verticalId)) return sendJson(res, 400, { error: "unknown topic" });
        const started = scheduleProofFinder(me.login, vaultRootForUser(me), verticalId);
        return sendJson(res, started ? 202 : 409, started ? { started: true } : { error: "already searching" });
      }
      const ppm = p.match(/^\/api\/publisher\/proofs\/(\d+)$/);
      if (req.method === "PATCH" && ppm && ppm[1]) {
        if (!patchProof(Number(ppm[1]), readProofInput(await readBody(req)))) return sendJson(res, 404, { error: "proof not found" });
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === "DELETE" && ppm && ppm[1]) {
        if (!deleteProof(Number(ppm[1]))) return sendJson(res, 404, { error: "proof not found" });
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === "GET" && p === "/api/publisher/samples") {
        return sendJson(res, 200, { samples: listSamples() });
      }
      if (req.method === "POST" && p === "/api/publisher/samples") {
        const body = await readBody(req, 64 * 1024);
        const text = String(body.body || "").trim();
        if (text.length < 40) return sendJson(res, 400, { error: "paste a whole post (40+ characters)" });
        const id = addSample({ body: text, vertical_id: body.vertical_id == null ? null : Number(body.vertical_id) || null, source: "pasted" });
        return sendJson(res, 200, id ? { id } : { duplicate: true });
      }
      if (req.method === "POST" && p === "/api/publisher/samples/import") {
        const body = await readBody(req, 8 * 1024 * 1024);
        try {
          return sendJson(res, 200, importLinkedInShares(String(body.csv || "")));
        } catch (e) {
          return sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) });
        }
      }
      const psm = p.match(/^\/api\/publisher\/samples\/(\d+)$/);
      if (req.method === "GET" && psm && psm[1]) {
        const sample = getSample(Number(psm[1]));
        return sample ? sendJson(res, 200, { sample }) : sendJson(res, 404, { error: "sample not found" });
      }
      if (req.method === "PATCH" && psm && psm[1]) {
        const body = await readBody(req);
        if (!patchSample(Number(psm[1]), { vertical_id: body.vertical_id == null ? null : Number(body.vertical_id) || null })) return sendJson(res, 404, { error: "sample not found" });
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === "DELETE" && psm && psm[1]) {
        if (!deleteSample(Number(psm[1]))) return sendJson(res, 404, { error: "sample not found" });
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === "POST" && p === "/api/publisher/draft") {
        const body = await readBody(req);
        const verticalId = Number(body.verticalId);
        if (!Number.isFinite(verticalId) || !getPublisherVertical(verticalId)) {
          return sendJson(res, 400, { error: "verticalId required" });
        }
        const pillar = ["proof", "teach", "take", "story"].includes(String(body.pillar || ""))
          ? (String(body.pillar) as "proof" | "teach" | "take" | "story")
          : undefined;
        // YouTube script: on-demand generation pass (never from the tick).
        // Optional topic and/or seedDraftId (expand an existing post into a script).
        if (String(body.format || "") === "yt_script") {
          const seedId = Number.isFinite(Number(body.seedDraftId)) ? Number(body.seedDraftId) : undefined;
          scheduleYouTubeScript(me.login, verticalId, body.topic ? String(body.topic) : undefined, seedId);
          return sendJson(res, 200, { ok: true, note: "scripting in background (~1-2 min)" });
        }
        // A body means a hand-written draft (the "+ Write" flow) — save it
        // directly; no research pass.
        if (typeof body.body === "string" && body.body.trim()) {
          const v = getPublisherVertical(verticalId)!;
          const id = createPublisherDraft({
            verticalId, pillar: pillar ?? "story", body: body.body.trim(),
            language: v.language && v.language !== "de+en" ? v.language : "de",
            sourceUrl: typeof body.source_url === "string" ? body.source_url : null,
            sourceNote: typeof body.source_note === "string" ? body.source_note : null,
            research: body.research && typeof body.research === "object" ? JSON.stringify(body.research) : null,
            hooks: Array.isArray(body.hooks) ? JSON.stringify(body.hooks.filter((h) => typeof h === "string")) : null,
            imagePrompt: typeof body.image_prompt === "string" ? body.image_prompt : null,
            proofIds: Array.isArray(body.proof_ids) ? JSON.stringify((body.proof_ids as unknown[]).map(Number).filter(Number.isFinite)) : null,
            firstComment: typeof body.first_comment === "string" && body.first_comment.trim() ? body.first_comment.trim().slice(0, 3000) : null,
          });
          return sendJson(res, 200, { id });
        }
        // Grounded writer: kept proof + voice samples.
        const proofIds = Array.isArray(body.proofIds) ? (body.proofIds as unknown[]).map(Number).filter(Number.isFinite) : undefined;
        const angle = typeof body.angle === "string" ? body.angle : typeof body.topic === "string" ? body.topic : undefined;
        // No pillar given: the writer takes the topic's next format from its results.
        // Its image starts the moment the text is saved, so the post opens with both.
        if (!scheduleGroundedDraft(me.login, { verticalId, pillar, proofIds, angle, vaultRoot: vaultRootForUser(me), onCreated: (id) => { startDraftImage(me, id); } })) {
          return sendJson(res, 409, { error: "a draft is already being written" });
        }
        // Keep the proof bank filling itself: a weekly look through his notes for this topic.
        if (proofFindDue(verticalId)) scheduleProofFinder(me.login, vaultRootForUser(me), verticalId);
        return sendJson(res, 202, { ok: true, startedAt: Date.now() });
      }
      const pdm = p.match(/^\/api\/publisher\/drafts\/(\d+)$/);
      // One post, for agents (the memory server's publisher_get_draft): its text,
      // what blocks it from going out, and where its image stands. Small on
      // purpose; the pane reads the full list from GET /api/publisher.
      if (req.method === "GET" && pdm && pdm[1]) {
        const id = Number(pdm[1]);
        const d = getPublisherDraft(id);
        if (!d) return sendJson(res, 404, { error: "draft not found" });
        const topic = d.vertical_id != null ? getPublisherVertical(d.vertical_id) : null;
        const jobs = imageJobs.snapshot();
        return sendJson(res, 200, {
          id: d.id, topicId: d.vertical_id, topic: topic?.name ?? null, title: d.source_note, status: d.status,
          scheduledAt: d.scheduled_at, format: d.pillar, text: d.body, firstComment: d.first_comment,
          chars: d.body.length, blockers: blockersForDraft(d),
          image: { attached: !!d.image_url, url: d.image_url, generating: jobs.imaging.includes(id), error: jobs.imageErrors[id] ?? null },
          createdAt: d.created_at,
        });
      }
      if (req.method === "PATCH" && pdm && pdm[1]) {
        const id = Number(pdm[1]);
        const body = await readBody(req);
        const existing = getPublisherDraft(id);
        if (!existing) return sendJson(res, 404, { error: "draft not found" });
        // Results learn from the format a post went out with, so it's fixed from then on.
        if ((existing.status === "posted" || existing.status === "posting") && typeof body.pillar === "string" && body.pillar !== existing.pillar) {
          return sendJson(res, 409, { error: "This post is published; its format stays what it went out as." });
        }
        // External editorial work keeps its sources and measured learning on
        // the same record as the copy. No generation or publishing side effect.
        const editorial: Parameters<typeof patchPublisherDraft>[1] = {};
        for (const k of ["source_url", "source_note"] as const) {
          if (k in body) editorial[k] = body[k] == null ? null : String(body[k]);
        }
        if ("research" in body) {
          if (body.research != null && (typeof body.research !== "object" || Array.isArray(body.research))) {
            return sendJson(res, 400, { error: "research must be an object or null" });
          }
          editorial.research = body.research == null ? null : JSON.stringify(body.research);
        }
        if ("hooks" in body) {
          if (body.hooks != null && !Array.isArray(body.hooks)) return sendJson(res, 400, { error: "hooks must be an array or null" });
          editorial.hooks = body.hooks == null ? null : JSON.stringify((body.hooks as unknown[]).filter((h) => typeof h === "string"));
        }
        if ("proof_ids" in body) {
          editorial.proof_ids = Array.isArray(body.proof_ids) ? JSON.stringify((body.proof_ids as unknown[]).map(Number).filter(Number.isFinite)) : null;
        }
        if ("questions" in body) {
          const qs = Array.isArray(body.questions) ? (body.questions as unknown[]).filter((q): q is string => typeof q === "string" && !!q.trim()).slice(0, 3) : [];
          editorial.questions = qs.length ? JSON.stringify(qs) : null;
        }
        if ("first_comment" in body) {
          const c = body.first_comment == null ? "" : String(body.first_comment).trim().slice(0, 3000);
          editorial.first_comment = c || null;
        }
        if (Object.keys(editorial).length) patchPublisherDraft(id, editorial);
        if (typeof body.body === "string" && body.body.trim()) {
          if (!patchPublisherDraft(id, { body: body.body })) return sendJson(res, 404, { error: "draft not found" });
        }
        if (typeof body.pillar === "string" && ["proof", "teach", "take", "story"].includes(body.pillar)) {
          patchPublisherDraft(id, { pillar: body.pillar as "proof" | "teach" | "take" | "story" });
        }
        // Moving a post to another topic: only before it's published.
        if ("verticalId" in body) {
          const vid = Number(body.verticalId);
          if (!Number.isFinite(vid) || !getPublisherVertical(vid)) return sendJson(res, 400, { error: "unknown topic" });
          if (vid !== existing.vertical_id) {
            if (existing.status === "posted" || existing.status === "posting") return sendJson(res, 409, { error: "This post is published; its topic stays." });
            patchPublisherDraft(id, { vertical_id: vid });
          }
        }
        // Hand-logged LinkedIn metrics (the API gates personal-post analytics).
        const metrics: Partial<Record<"impressions" | "reactions" | "comments" | "leads", number | null>> = {};
        for (const k of ["impressions", "reactions", "comments", "leads"] as const) {
          if (k in body) metrics[k] = body[k] == null || body[k] === "" ? null : Math.max(0, Math.round(Number(body[k]) || 0));
        }
        if (Object.keys(metrics).length) patchPublisherDraft(id, metrics);
        // Image: the pasted generated image URL, or an edited image prompt.
        if ("image_url" in body) patchPublisherDraft(id, { image_url: body.image_url == null ? null : String(body.image_url) });
        if ("image_prompt" in body) patchPublisherDraft(id, { image_prompt: body.image_prompt == null ? null : String(body.image_prompt) });
        // The live post's URL — enables analytics auto-sync. Parse the URN from it.
        if ("post_url" in body) {
          const u = body.post_url == null ? "" : String(body.post_url).trim();
          patchPublisherDraft(id, { post_url: u || null, post_urn: u ? parsePostUrn(u) : null });
        }
        const action = String(body.action || "");
        if (action === "sync") {
          const r = await syncDraftMetrics(id);
          return sendJson(res, r.ok ? 200 : 400, r.ok ? r : { error: r.reason });
        }
        if (action === "gen-image") {
          const direction = typeof body.direction === "string" ? body.direction.slice(0, 500) : "";
          const style = typeof body.style === "string" && (body.style === "auto" || isImagePreset(body.style)) ? body.style : "";
          // His own words for the image, sent as they are (the image library's way): no post, no style recipe.
          const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 4000) : "";
          if (!startDraftImage(me, id, direction, style, prompt)) return sendJson(res, 409, { error: "an image for this post is already on the way" });
          return sendJson(res, 202, { started: true });
        }
        if (action === "fix") {
          // Fix it: the editor's pass over the saved text (the editor saves first).
          // Returns the new version without saving it; the editor applies it, with Undo.
          const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";
          const answers = Array.isArray(body.answers)
            ? (body.answers as unknown[]).flatMap((a) => {
                const q = a && typeof a === "object" ? (a as { question?: unknown; answer?: unknown }) : null;
                return q && typeof q.question === "string" && typeof q.answer === "string" && q.answer.trim()
                  ? [{ question: q.question.slice(0, 300), answer: q.answer.trim().slice(0, 600) }] : [];
              }).slice(0, 5)
            : [];
          try {
            const fixed = await fixDraft(me.login, id, { note, answers, vaultRoot: vaultRootForUser(me) });
            if (fixed === "busy") return sendJson(res, 409, { error: "Mana is already fixing this post." });
            return fixed ? sendJson(res, 200, fixed) : sendJson(res, 404, { error: "draft not found" });
          } catch (e) {
            return sendJson(res, 502, { error: `Fix it didn't come back: ${e instanceof Error ? e.message : String(e)}` });
          }
        }
        if (action === "gen-image-prompt") {
          const pr = await generateDraftImagePrompt(me.login, id);
          return sendJson(res, pr ? 200 : 400, pr ? { ok: true, image_prompt: pr } : { error: "couldn't generate an image prompt — try again" });
        }
        // While LinkedIn has it, its status belongs to the posting path. "I
        // posted it" still works, for when it went out and the cockpit didn't hear.
        if (["ready", "schedule", "unschedule", "discard", "reopen", "unpost"].includes(action) && getPublisherDraft(id)?.status === "posting") {
          return sendJson(res, 409, { error: "This post is going out right now. Give it a moment." });
        }
        if (action === "ready") {
          // Approved without posting (older clients and chat): it sits in Drafts.
          patchPublisherDraft(id, { status: "approved", scheduled_at: null });
        } else if (action === "schedule") {
          const at = Math.floor(Number(body.at));
          if (!Number.isFinite(at) || at < Math.floor(Date.now() / 1000) - 60) return sendJson(res, 400, { error: "pick a time in the future" });
          patchPublisherDraft(id, { status: "approved", scheduled_at: at });
        } else if (action === "unschedule") {
          patchPublisherDraft(id, { scheduled_at: null });
        } else if (action === "publish" || action === "approve") {
          // "approve" is the older name: it has always meant post now. Waits for
          // the outcome (a few seconds) so the editor can say what happened.
          const r = await publishDraft(id, me.login);
          if (r.outcome === "missing") return sendJson(res, 404, { error: "draft not found" });
          if (r.outcome === "blocked") return sendJson(res, 409, { error: "This post can't go out yet.", reasons: r.reasons });
          if (r.outcome === "busy") return sendJson(res, 409, { error: "This post is already out, or going out right now." });
          if (r.outcome === "failed") return sendJson(res, 502, { error: r.error });
          return sendJson(res, 200, { ok: true, status: r.outcome === "posted" ? "posted" : "approved", url: r.outcome === "posted" ? r.url : null });
        } else if (action === "discard") {
          if (!patchPublisherDraft(id, { status: "discarded" })) return sendJson(res, 404, { error: "draft not found" });
        } else if (action === "reopen") {
          // Back to Drafts drops any time: a draft never posts by itself.
          if (!patchPublisherDraft(id, { status: "draft", scheduled_at: null })) return sendJson(res, 404, { error: "draft not found" });
        } else if (action === "mark-posted") {
          // manual copy-paste flow: he posted it himself on LinkedIn
          // He posted it by hand: the hook that went out is the text's first line.
          if (!patchPublisherDraft(id, { status: "posted", hook_used: hookOf(getPublisherDraft(id)?.body ?? "") })) return sendJson(res, 404, { error: "draft not found" });
        } else if (action === "unpost") {
          // mis-tap on "I posted it" (or the LinkedIn post was removed) —
          // back to Drafts, posted_at cleared. Doesn't touch LinkedIn.
          if (!patchPublisherDraft(id, { status: "draft", scheduled_at: null })) return sendJson(res, 404, { error: "draft not found" });
        }
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === "DELETE" && pdm && pdm[1]) {
        if (!deletePublisherDraft(Number(pdm[1]))) return sendJson(res, 404, { error: "draft not found" });
        return sendJson(res, 200, { ok: true });
      }
      return sendJson(res, 404, { error: "not found" });
    }

    // ── Members (owner only) ───────────────────────────────────────────────
    // The one list both doors read (lib/members.ts). Removing someone closes
    // the doors and keeps their vault; adding them back restores it.
    if (p === "/api/members" || p.startsWith("/api/members/")) {
      const me = userFromRequest(req);
      if (me.role !== "owner") return sendJson(res, 403, { error: "owner only" });
      const shape = (m: MemberRow) => ({
        login: m.login,
        name: m.display_name || getSetting(`user:${m.login}:display_name`) || getSetting(`user:${m.login}:tailscale_name`) || "",
        ai: m.ai,
        status: m.status,
        addedAt: m.added_at,
        removedAt: m.removed_at,
        lastSeen: m.last_seen,
        lastDoor: m.last_door,
      });
      try {
        if (req.method === "GET" && p === "/api/members") {
          return sendJson(res, 200, {
            owner: { login: OWNER_LOGIN, name: me.displayName },
            members: members.list().map(shape),
            signInUrl: OWNER.signInUrl ?? "",
          });
        }
        if (req.method === "POST" && p === "/api/members") {
          const body = await readBody(req);
          const m = members.add({ email: body.email, name: body.name, ai: body.ai });
          logAudit({ tool: "member-added", params: { login: m.login, ai: m.ai } });
          return sendJson(res, 200, { member: shape(m) });
        }
        const mm = p.match(/^\/api\/members\/([^/]+)$/);
        if (req.method === "PATCH" && mm && mm[1]) {
          const login = decodeURIComponent(mm[1]);
          const body = await readBody(req);
          let m = members.get(login);
          if (!m) return sendJson(res, 404, { error: "No member with that email." });
          if (body.name !== undefined) m = members.rename(login, body.name);
          if (body.ai !== undefined) m = members.setAi(login, body.ai);
          if (body.status === "removed") m = members.remove(login);
          else if (body.status === "active") m = members.restore(login);
          else if (body.status !== undefined) return sendJson(res, 400, { error: "status must be active or removed" });
          logAudit({ tool: "member-changed", params: { login: m.login, ai: m.ai, status: m.status } });
          return sendJson(res, 200, { member: shape(m) });
        }
      } catch (e) {
        if (e instanceof MemberError) return sendJson(res, 400, { error: e.message });
        throw e;
      }
      return sendJson(res, 404, { error: "not found" });
    }

    // ── Finance (tool: tools/finance/, SHARED household) ───────────────────
    // NOT per-user: every finance db helper keys to financeUser() (the owner
    // login), so the owner's household shares one ledger (like grocery), regardless of
    // who's signed in.
    if (req.method === "GET" && p === "/api/finance/settings") {
      let recurringColumns: string[] | null = null;
      const raw = getFinanceSetting("recurring_columns");
      if (raw) { try { recurringColumns = JSON.parse(raw); } catch { /* ignore */ } }
      const base = getBaseCurrency();
      // Saved currencies the user picks from; default to just the base.
      let currencies: string[] = [base];
      const csv = getFinanceSetting("currencies");
      if (csv) { try { const a = JSON.parse(csv); if (Array.isArray(a) && a.length) currencies = a.map((c: unknown) => String(c)); } catch { /* ignore */ } }
      let cards: Record<string, boolean> = { savingsGoal: true, fixedPayments: true, expenseDonut: true };
      const cardsRaw = getFinanceSetting("cards");
      if (cardsRaw) { try { cards = { ...cards, ...JSON.parse(cardsRaw) }; } catch { /* ignore */ } }
      // Budget-view card layout (order + span per card). Null → client default.
      let budgetLayout: unknown = null;
      const layoutRaw = getFinanceSetting("budget_layout");
      if (layoutRaw) { try { budgetLayout = JSON.parse(layoutRaw); } catch { /* ignore */ } }
      return sendJson(res, 200, {
        baseCurrency: base,
        recurringColumns,
        currencies,
        lastCurrency: getFinanceSetting("last_currency") || base,
        supportedCurrencies: SUPPORTED_CURRENCIES,
        cards,
        recurringAsPaid: getFinanceSetting("recurring_as_paid") === "1",
        budgetLayout,
      });
    }
    if (req.method === "POST" && p === "/api/finance/budget-layout") {
      const body = await readBody(req);
      if (!Array.isArray(body.layout)) return sendJson(res, 400, { error: "layout array required" });
      const ALLOWED = new Set(["expenses", "fixed", "savings", "donut"]);
      const seen = new Set<string>();
      const list = body.layout
        .filter((x: unknown): x is { id: unknown; span?: unknown } => typeof x === "object" && x != null)
        .map((x) => ({ id: String((x as { id: unknown }).id), span: (x as { span?: unknown }).span === 2 ? 2 : 1 }))
        .filter((x) => ALLOWED.has(x.id) && !seen.has(x.id) && (seen.add(x.id), true));
      setFinanceSetting("budget_layout", JSON.stringify(list));
      return sendJson(res, 200, { ok: true, budgetLayout: list });
    }
    if (req.method === "POST" && p === "/api/finance/recurring-as-paid") {
      const body = await readBody(req);
      setFinanceSetting("recurring_as_paid", body.value ? "1" : "0");
      return sendJson(res, 200, { ok: true, recurringAsPaid: !!body.value });
    }
    if (req.method === "POST" && p === "/api/finance/cards") {
      const body = await readBody(req);
      if (typeof body.cards !== "object" || body.cards == null) return sendJson(res, 400, { error: "cards object required" });
      const cards = body.cards as Record<string, unknown>;
      const cur: Record<string, boolean> = { savingsGoal: true, fixedPayments: true, expenseDonut: true };
      const raw = getFinanceSetting("cards");
      if (raw) { try { Object.assign(cur, JSON.parse(raw)); } catch { /* ignore */ } }
      for (const k of ["savingsGoal", "fixedPayments", "expenseDonut"]) {
        if (k in cards) cur[k] = !!cards[k];
      }
      setFinanceSetting("cards", JSON.stringify(cur));
      return sendJson(res, 200, { ok: true, cards: cur });
    }
    if (req.method === "POST" && p === "/api/finance/recurring-columns") {
      const body = await readBody(req);
      if (!Array.isArray(body.columns)) return sendJson(res, 400, { error: "columns array required" });
      setFinanceSetting("recurring_columns", JSON.stringify(body.columns.map((c: unknown) => String(c))));
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "POST" && p === "/api/finance/currencies") {
      const body = await readBody(req);
      if (!Array.isArray(body.currencies)) return sendJson(res, 400, { error: "currencies array required" });
      // Keep only FX-supported codes so conversion always works; preserve order, dedup.
      const seen = new Set<string>();
      const list = body.currencies
        .map((c: unknown) => String(c).toUpperCase().trim())
        .filter((c: string) => SUPPORTED_CURRENCIES.includes(c) && !seen.has(c) && (seen.add(c), true));
      if (!list.length) return sendJson(res, 400, { error: "no valid currencies" });
      setFinanceSetting("currencies", JSON.stringify(list));
      return sendJson(res, 200, { ok: true, currencies: list });
    }
    if (req.method === "POST" && p === "/api/finance/base-currency") {
      const body = await readBody(req);
      const cur = String(body.currency || "").toUpperCase().trim();
      if (!SUPPORTED_CURRENCIES.includes(cur)) return sendJson(res, 400, { error: "currency must be one of the supported codes" });
      setBaseCurrency(cur);
      return sendJson(res, 200, { ok: true, baseCurrency: getBaseCurrency() });
    }
    if (req.method === "GET" && p === "/api/finance/budget") {
      const month = url.searchParams.get("month") || new Date().toISOString().slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(month)) return sendJson(res, 400, { error: "month must be YYYY-MM" });
      return sendJson(res, 200, await buildBudgetView(month));
    }
    if (req.method === "GET" && p === "/api/finance/year") {
      const y = Number(url.searchParams.get("year"));
      const year = Number.isInteger(y) && y >= 2000 && y <= 2100 ? y : new Date().getUTCFullYear();
      return sendJson(res, 200, await buildYearView(year));
    }
    if (req.method === "GET" && p === "/api/finance/transactions") {
      const month = url.searchParams.get("month") || undefined;
      const categoryId = url.searchParams.get("categoryId");
      const typeParam = url.searchParams.get("type");
      const txns = listFinanceTransactions({
        month: month && /^\d{4}-\d{2}$/.test(month) ? month : undefined,
        categoryId: categoryId ? Number(categoryId) : undefined,
        type: typeParam === "income" || typeParam === "expense" ? typeParam : undefined,
      });
      return sendJson(res, 200, { items: await attachBaseToTxns(txns) });
    }
    if (req.method === "POST" && p === "/api/finance/transaction") {
      const body = await readBody(req);
      const amount = Number(body.amount);
      if (!Number.isFinite(amount) || amount <= 0) return sendJson(res, 400, { error: "amount must be a positive number" });
      const type: FinanceTxType = body.type === "income" ? "income" : "expense";
      const today = new Date().toISOString().slice(0, 10);
      const date = typeof body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : today;
      let categoryId: number | null = null;
      if (type === "expense") {
        if (body.categoryId != null) categoryId = Number(body.categoryId);
        else if (body.category) {
          const c = findFinanceCategoryByName(String(body.category));
          categoryId = c ? c.id : createFinanceCategory({ name: String(body.category) });
        }
      }
      let accountId: number | null = null;
      if (body.accountId != null) accountId = Number(body.accountId);
      else if (body.account) {
        const a = findFinanceAccountByName(String(body.account));
        if (a) accountId = a.id;
      }
      const currency = String(body.currency || getBaseCurrency()).toUpperCase();
      const id = createFinanceTransaction({
        type, date, originalAmount: amount,
        originalCurrency: currency,
        categoryId, accountId,
        name: body.name != null ? String(body.name) : null,
        source: type === "income" && body.source != null ? String(body.source) : null,
        notes: body.notes != null ? String(body.notes) : null,
      });
      if (SUPPORTED_CURRENCIES.includes(currency)) setFinanceSetting("last_currency", currency); // remember for faster next entry
      return sendJson(res, 200, { id });
    }
    const finTxM = p.match(/^\/api\/finance\/transaction\/(\d+)$/);
    if (req.method === "PATCH" && finTxM && finTxM[1]) {
      const body = await readBody(req);
      const patch: Record<string, unknown> = {};
      if (body.date != null) patch.date = String(body.date);
      if (body.amount != null) patch.original_amount = Number(body.amount);
      if (body.currency != null) patch.original_currency = String(body.currency).toUpperCase();
      if (body.categoryId !== undefined) patch.category_id = body.categoryId == null ? null : Number(body.categoryId);
      if (body.name !== undefined) patch.name = body.name == null ? null : String(body.name);
      if (body.notes !== undefined) patch.notes = body.notes == null ? null : String(body.notes);
      patchFinanceTransaction(Number(finTxM[1]), patch);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && finTxM && finTxM[1]) {
      deleteFinanceTransaction(Number(finTxM[1]));
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "GET" && p === "/api/finance/categories") {
      return sendJson(res, 200, { items: listFinanceCategories(url.searchParams.get("all") === "1") });
    }
    if (req.method === "POST" && p === "/api/finance/category") {
      const body = await readBody(req);
      const name = String(body.name || "").trim();
      if (!name) return sendJson(res, 400, { error: "name is required" });
      const id = createFinanceCategory({ name, icon: body.icon != null ? String(body.icon) : null });
      return sendJson(res, 200, { id });
    }
    const finCatM = p.match(/^\/api\/finance\/category\/(\d+)$/);
    if (req.method === "PATCH" && finCatM && finCatM[1]) {
      const body = await readBody(req);
      const patch: { active?: 0 | 1; name?: string; icon?: string | null } = {};
      if (body.active !== undefined) patch.active = body.active ? 1 : 0;
      if (typeof body.name === "string") patch.name = body.name;
      if ("icon" in body) patch.icon = body.icon == null ? null : String(body.icon);
      patchFinanceCategory(Number(finCatM[1]), patch);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && finCatM && finCatM[1]) {
      return sendJson(res, 200, { ok: deleteFinanceCategory(Number(finCatM[1])) });
    }
    if (req.method === "POST" && p === "/api/finance/budget") {
      const body = await readBody(req);
      const categoryId = Number(body.categoryId);
      const amount = Number(body.amount);
      const month = typeof body.month === "string" && /^\d{4}-\d{2}$/.test(body.month) ? body.month : new Date().toISOString().slice(0, 7);
      if (!Number.isFinite(categoryId) || !Number.isFinite(amount)) return sendJson(res, 400, { error: "categoryId and amount are required" });
      setFinanceBudget({ month, categoryId, amount });
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "POST" && p === "/api/finance/savings-goal") {
      const body = await readBody(req);
      const month = typeof body.month === "string" && /^\d{4}-\d{2}$/.test(body.month) ? body.month : new Date().toISOString().slice(0, 7);
      const amount = Number(body.amount);
      if (!Number.isFinite(amount) || amount < 0) return sendJson(res, 400, { error: "amount must be a number >= 0" });
      setFinanceSetting(`savings_goal:${month}`, String(Math.round(amount)));
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "GET" && p === "/api/finance/accounts") {
      return sendJson(res, 200, { items: listFinanceAccounts(url.searchParams.get("all") === "1") });
    }
    if (req.method === "POST" && p === "/api/finance/account") {
      const body = await readBody(req);
      const name = String(body.name || "").trim();
      const currency = String(body.currency || "").trim();
      if (!name || !currency) return sendJson(res, 400, { error: "name and currency are required" });
      const openingBalance = body.openingBalance === undefined ? null : Number(body.openingBalance);
      if (openingBalance !== null && (!Number.isFinite(openingBalance) || openingBalance <= 0)) {
        return sendJson(res, 400, { error: "opening balance must be positive" });
      }
      const date = typeof body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
        ? body.date : new Date().toISOString().slice(0, 10);
      const id = db.transaction(() => {
        const accountId = createFinanceAccount({
          name, currency,
          type: body.type === "debt" ? "debt" : "asset",
          bucket: body.bucket ? String(body.bucket) : null,
          subtype: body.subtype ? String(body.subtype) : null,
        });
        if (openingBalance !== null) setNetworthBalance({ date, accountId, originalAmount: openingBalance, originalCurrency: currency });
        return accountId;
      })();
      return sendJson(res, 200, { id });
    }
    if (req.method === "GET" && p === "/api/finance/networth") {
      const qm = url.searchParams.get("month");
      const month = qm && /^\d{4}-\d{2}$/.test(qm) ? qm : new Date().toISOString().slice(0, 7);
      return sendJson(res, 200, await buildNetworthView(month));
    }
    if (req.method === "POST" && p === "/api/finance/networth") {
      const body = await readBody(req);
      const accountId = Number(body.accountId);
      const amount = Number(body.amount);
      if (!Number.isFinite(accountId) || !Number.isFinite(amount)) return sendJson(res, 400, { error: "accountId and amount are required" });
      const acct = listFinanceAccounts(true).find((a) => a.id === accountId);
      if (!acct) return sendJson(res, 404, { error: "account not found" });
      const date = typeof body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : new Date().toISOString().slice(0, 10);
      setNetworthBalance({ date, accountId, originalAmount: amount, originalCurrency: body.currency ? String(body.currency).toUpperCase() : acct.currency });
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "GET" && p === "/api/finance/recurring") {
      const cats = listFinanceCategories(true);
      const catName = new Map(cats.map((c) => [c.id, c.name]));
      const catIcon = new Map(cats.map((c) => [c.id, c.icon]));
      const acctName = new Map(listFinanceAccounts(true).map((a) => [a.id, a.name]));
      const base = getBaseCurrency();
      const recs = listFinanceRecurring();
      const today = new Date().toISOString().slice(0, 10);
      await ensureRates(recs.map((r): FxNeed => ({ date: today, from: r.original_currency, to: base })));
      const items = recs.map((r) => ({
        ...r,
        base: toBaseCached(r.original_amount, r.original_currency, today, base),
        baseCurrency: base,
        category_name: r.category_id != null ? catName.get(r.category_id) ?? null : null,
        category_icon: r.category_id != null ? catIcon.get(r.category_id) ?? null : null,
        account_name: r.account_id != null ? acctName.get(r.account_id) ?? null : null,
      }));
      return sendJson(res, 200, { items });
    }
    if (req.method === "POST" && p === "/api/finance/recurring") {
      const body = await readBody(req);
      const name = String(body.name || "").trim();
      const amount = Number(body.amount);
      if (!name || !Number.isFinite(amount) || amount <= 0) return sendJson(res, 400, { error: "name and positive amount are required" });
      const type: FinanceTxType = body.type === "income" ? "income" : "expense";
      let categoryId: number | null = null;
      if (type === "expense" && body.category) {
        const c = findFinanceCategoryByName(String(body.category));
        categoryId = c ? c.id : createFinanceCategory({ name: String(body.category) });
      } else if (body.categoryId != null) categoryId = Number(body.categoryId);
      const start = typeof body.start === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.start) ? body.start : new Date().toISOString().slice(0, 10);
      const id = createFinanceRecurring({
        name, type, categoryId,
        frequency: body.frequency === "weekly" || body.frequency === "quarterly" || body.frequency === "yearly" ? body.frequency : "monthly",
        originalAmount: amount,
        originalCurrency: String(body.currency || getBaseCurrency()),
        startDate: start,
        endDate: typeof body.end === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.end) ? body.end : null,
      });
      return sendJson(res, 200, { id });
    }
    const finRecM = p.match(/^\/api\/finance\/recurring\/(\d+)$/);
    if (req.method === "PATCH" && finRecM && finRecM[1]) {
      const body = await readBody(req);
      const patch: Record<string, unknown> = {};
      if (typeof body.name === "string" && body.name.trim()) patch.name = body.name.trim();
      if (body.type === "income" || body.type === "expense") patch.type = body.type;
      if (body.amount != null && Number.isFinite(Number(body.amount))) patch.original_amount = Number(body.amount);
      if (typeof body.currency === "string" && body.currency.trim()) patch.original_currency = body.currency.toUpperCase().trim();
      if (body.frequency === "weekly" || body.frequency === "monthly" || body.frequency === "quarterly" || body.frequency === "yearly") patch.frequency = body.frequency;
      if (typeof body.start === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.start)) patch.start_date = body.start;
      // end: a YYYY-MM-DD cancels (sets the end), null clears the cancellation.
      if ("end" in body) patch.end_date = typeof body.end === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.end) ? body.end : null;
      if ("category" in body) {
        if (body.category == null || body.category === "") patch.category_id = null;
        else {
          const c = findFinanceCategoryByName(String(body.category));
          patch.category_id = c ? c.id : createFinanceCategory({ name: String(body.category) });
        }
      }
      patchFinanceRecurring(Number(finRecM[1]), patch);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && finRecM && finRecM[1]) {
      deleteFinanceRecurring(Number(finRecM[1]));
      return sendJson(res, 200, { ok: true });
    }

    // ── Circle (tool: tools/circle/, private/per-user) ─────────────────────
    // Relationship memory, scoped by user_login like goals/office. Each
    // resident keeps their own people. Photos are inlined base64 data URLs,
    // so person POST/PATCH use a larger body cap.
    // Report which contact the user is currently viewing (or null for the list),
    // so the circle-keeper's live-state can mark it. Fire-and-forget from the client.
    if (req.method === "POST" && p === "/api/circle/focus") {
      const body = await readBody(req);
      setCircleFocus(body.id == null ? null : Number(body.id));
      return sendJson(res, 200, { ok: true });
    }
    // Photos are stored as inline base64 data URLs (~50KB each). Inlining them
    // made /api/circle ~800KB for 14 people, re-downloaded on every open,
    // mutation and chat refresh: 2-17s per load over Tailscale. The JSON now
    // carries a content-versioned URL instead, and the bytes come from
    // /api/circle/person/:id/photo, which the browser caches for good (the ?v=
    // hash changes whenever the photo does).
    const photoRef = <T extends { id: number; photo: string | null }>(row: T): T => {
      if (!row.photo || !row.photo.startsWith("data:")) return row;
      const v = createHash("sha1").update(row.photo).digest("hex").slice(0, 12);
      return { ...row, photo: `/api/circle/person/${row.id}/photo?v=${v}` };
    };
    const photoM = p.match(/^\/api\/circle\/person\/(\d+)\/photo$/);
    if (req.method === "GET" && photoM && photoM[1]) {
      const photo = getPerson(Number(photoM[1]))?.photo ?? null;
      const m = photo ? /^data:([^;,]+)(;base64)?,(.*)$/s.exec(photo) : null;
      if (!m) return sendJson(res, 404, { error: "no photo" });
      const bytes = m[2] ? Buffer.from(m[3]!, "base64") : Buffer.from(decodeURIComponent(m[3]!), "utf8");
      return send(res, 200, bytes, {
        "content-type": m[1]!,
        "content-length": bytes.length,
        "cache-control": "private, max-age=31536000, immutable",
      });
    }
    if (req.method === "GET" && p === "/api/circle") {
      const circles = listCircles();
      const people = listPeople(url.searchParams.get("circle"));
      const openMap = new Map<number, number>();
      for (const { person, open } of peopleWithOpenActions()) openMap.set(person.id, open);
      const withOpen = people.map((pr) => photoRef({ ...pr, open_actions: openMap.get(pr.id) ?? 0 }));
      return sendJson(res, 200, { circles, people: withOpen, pending_count: countPending() });
    }
    if (req.method === "POST" && p === "/api/circle/person") {
      const body = await readBody(req, 2 * 1024 * 1024);
      const name = String(body.name || "").trim();
      if (!name) return sendJson(res, 400, { error: "name is required" });
      const str = (v: unknown) => (v != null && String(v).trim() ? String(v).trim() : null);
      const id = createPerson({
        name,
        circle: str(body.circle),
        company: str(body.company),
        title: str(body.title),
        location: str(body.location),
        email: str(body.email),
        phone: str(body.phone),
        bio: str(body.bio),
        photo: typeof body.photo === "string" ? body.photo : null,
        tags: Array.isArray(body.tags) ? (body.tags as unknown[]).map(String) : null,
      });
      return sendJson(res, 200, { id });
    }
    const personM = p.match(/^\/api\/circle\/person\/(\d+)$/);
    if (req.method === "GET" && personM && personM[1]) {
      const detail = getPersonDetail(Number(personM[1]));
      if (!detail) return sendJson(res, 404, { error: "not found" });
      return sendJson(res, 200, { person: photoRef(detail) });
    }
    if (req.method === "PATCH" && personM && personM[1]) {
      const id = Number(personM[1]);
      const body = await readBody(req, 2 * 1024 * 1024);
      const patch: Record<string, string | number | null> = {};
      for (const k of ["name", "title", "company", "location", "email", "phone", "bio"] as const) {
        if (k in body) patch[k] = body[k] == null ? null : String(body[k]);
      }
      if ("photo" in body) patch.photo = body.photo == null ? null : String(body.photo);
      if ("tags" in body) patch.tags = Array.isArray(body.tags) ? JSON.stringify((body.tags as unknown[]).map(String)) : null;
      if ("circle" in body) patch.circle_id = resolveCircleId(body.circle == null ? null : String(body.circle));
      if ("circle_id" in body) patch.circle_id = body.circle_id == null ? null : Number(body.circle_id);
      if ("next_meet_date" in body) patch.next_meet_date = body.next_meet_date == null ? null : String(body.next_meet_date);
      if ("next_meet_notify" in body) patch.next_meet_notify = body.next_meet_notify ? 1 : 0;
      if ("last_met_date" in body && typeof body.last_met_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.last_met_date)) {
        patch.last_met_at = Math.floor(new Date(body.last_met_date + "T12:00:00").getTime() / 1000);
      }
      if ("last_met_at" in body) patch.last_met_at = body.last_met_at == null ? null : Number(body.last_met_at);
      if ("last_talked_at" in body) patch.last_talked_at = body.last_talked_at == null ? null : Number(body.last_talked_at);
      if (Object.keys(patch).length) patchPerson(id, patch);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && personM && personM[1]) {
      deletePerson(Number(personM[1]));
      return sendJson(res, 200, { ok: true });
    }
    // Membership: add to / remove from a circle (a person can be in several).
    const personCircleM = p.match(/^\/api\/circle\/person\/(\d+)\/circle(?:\/(\d+))?$/);
    if (req.method === "POST" && personCircleM && personCircleM[1] && !personCircleM[2]) {
      const body = await readBody(req);
      const cid = body.circle_id != null ? Number(body.circle_id)
        : resolveCircleId(body.circle == null ? null : String(body.circle));
      if (cid == null) return sendJson(res, 400, { error: "circle_id or circle name required" });
      addPersonToCircle(Number(personCircleM[1]), cid);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && personCircleM && personCircleM[1] && personCircleM[2]) {
      removePersonFromCircle(Number(personCircleM[1]), Number(personCircleM[2]));
      return sendJson(res, 200, { ok: true });
    }
    // Set a contact photo from a pasted image URL: the server fetches it (the
    // browser can't, due to CORS) and stores it inline as a data URL.
    const photoUrlM = p.match(/^\/api\/circle\/person\/(\d+)\/photo-url$/);
    if (req.method === "POST" && photoUrlM && photoUrlM[1]) {
      const body = await readBody(req);
      const url = String(body.url || "").trim();
      if (!/^https?:\/\/.+/i.test(url)) return sendJson(res, 400, { error: "need an http(s) image url" });
      try {
        const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(8000) });
        if (!r.ok) return sendJson(res, 502, { error: `fetch failed (${r.status})` });
        const ct = (r.headers.get("content-type") || "").split(";")[0]!.trim();
        if (!ct.startsWith("image/")) return sendJson(res, 400, { error: "that url isn't an image" });
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > 3 * 1024 * 1024) return sendJson(res, 400, { error: "image too large (max 3MB)" });
        patchPerson(Number(photoUrlM[1]), { photo: `data:${ct};base64,${buf.toString("base64")}` });
        return sendJson(res, 200, { ok: true });
      } catch (e) {
        return sendJson(res, 502, { error: e instanceof Error ? e.message : "fetch failed" });
      }
    }
    // Facts
    const personFactM = p.match(/^\/api\/circle\/person\/(\d+)\/fact$/);
    if (req.method === "POST" && personFactM && personFactM[1]) {
      const body = await readBody(req);
      const value = String(body.value || "").trim();
      if (!value) return sendJson(res, 400, { error: "value is required" });
      const id = addFact(Number(personFactM[1]), value, body.label == null ? null : String(body.label));
      return sendJson(res, 200, { id });
    }
    const factM = p.match(/^\/api\/circle\/fact\/(\d+)$/);
    if (req.method === "PATCH" && factM && factM[1]) {
      const body = await readBody(req);
      const patch: { label?: string | null; value?: string } = {};
      if ("label" in body) patch.label = body.label == null ? null : String(body.label);
      if ("value" in body) patch.value = String(body.value ?? "");
      updateFact(Number(factM[1]), patch);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && factM && factM[1]) {
      deleteFact(Number(factM[1]));
      return sendJson(res, 200, { ok: true });
    }
    // Notes (interactions + diary)
    const personNoteM = p.match(/^\/api\/circle\/person\/(\d+)\/note$/);
    if (req.method === "POST" && personNoteM && personNoteM[1]) {
      const body = await readBody(req);
      const noteBody = String(body.body || "").trim();
      if (!noteBody) return sendJson(res, 400, { error: "body is required" });
      const kind = body.kind === "diary" ? "diary" : "talk";
      const id = addNote(Number(personNoteM[1]), noteBody, kind, body.date == null ? null : String(body.date), body.title == null ? null : String(body.title));
      return sendJson(res, 200, { id });
    }
    const noteM = p.match(/^\/api\/circle\/note\/(\d+)$/);
    if (req.method === "PATCH" && noteM && noteM[1]) {
      const body = await readBody(req);
      const patch: { title?: string | null; body?: string; kind?: "talk" | "diary"; occurred_on?: string | null } = {};
      if ("title" in body) patch.title = body.title == null ? null : String(body.title);
      if ("body" in body) patch.body = String(body.body ?? "");
      if (body.kind === "talk" || body.kind === "diary") patch.kind = body.kind;
      if ("date" in body) patch.occurred_on = body.date == null ? null : String(body.date);
      updateNote(Number(noteM[1]), patch);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && noteM && noteM[1]) {
      deleteNote(Number(noteM[1]));
      return sendJson(res, 200, { ok: true });
    }
    // Action items
    const personActM = p.match(/^\/api\/circle\/person\/(\d+)\/action$/);
    if (req.method === "POST" && personActM && personActM[1]) {
      const body = await readBody(req);
      const actBody = String(body.body || "").trim();
      if (!actBody) return sendJson(res, 400, { error: "body is required" });
      const id = addAction(Number(personActM[1]), actBody);
      return sendJson(res, 200, { id });
    }
    const actM = p.match(/^\/api\/circle\/action\/(\d+)$/);
    if (req.method === "PATCH" && actM && actM[1]) {
      const body = await readBody(req);
      if ("body" in body) updateActionBody(Number(actM[1]), String(body.body ?? "").trim());
      else setActionDone(Number(actM[1]), body.done !== false && body.done !== "false" && body.done !== 0);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && actM && actM[1]) {
      deleteAction(Number(actM[1]));
      return sendJson(res, 200, { ok: true });
    }
    // Circles (groupings)
    if (req.method === "POST" && p === "/api/circle/circle") {
      const body = await readBody(req);
      const name = String(body.name || "").trim();
      if (!name) return sendJson(res, 400, { error: "name is required" });
      const id = createCircle(name);
      return sendJson(res, 200, { id });
    }
    if (req.method === "POST" && p === "/api/circle/circles/reorder") {
      const body = await readBody(req);
      const ids = Array.isArray(body.orderedIds) ? (body.orderedIds as unknown[]).map(Number) : [];
      reorderCircles(ids);
      return sendJson(res, 200, { ok: true });
    }
    const circleM = p.match(/^\/api\/circle\/circle\/(\d+)$/);
    if (req.method === "PATCH" && circleM && circleM[1]) {
      const body = await readBody(req);
      if (typeof body.name === "string" && body.name.trim()) renameCircle(Number(circleM[1]), body.name);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && circleM && circleM[1]) {
      deleteCircle(Number(circleM[1]));
      return sendJson(res, 200, { ok: true });
    }
    // Pending confirm queue
    if (req.method === "GET" && p === "/api/circle/pending") {
      return sendJson(res, 200, { pending: listPending(), people: listPeople().map(photoRef) });
    }
    const pendConfirmM = p.match(/^\/api\/circle\/pending\/(\d+)\/confirm$/);
    if (req.method === "POST" && pendConfirmM && pendConfirmM[1]) {
      const body = await readBody(req);
      const personId = body.person_id == null ? null : Number(body.person_id);
      const ok = confirmPending(Number(pendConfirmM[1]), personId);
      return sendJson(res, ok ? 200 : 400, { ok });
    }
    const pendM = p.match(/^\/api\/circle\/pending\/(\d+)$/);
    if (req.method === "DELETE" && pendM && pendM[1]) {
      rejectPending(Number(pendM[1]));
      return sendJson(res, 200, { ok: true });
    }

    // ── Twemoji SVG cache (colorful category icons, owned after first fetch) ──
    // The finance tool stores an emoji per category; the client requests its
    // Twemoji SVG here. First hit fetches from jsdelivr and caches to disk;
    // every hit after is served locally, so it works offline and stays owned.
    const twm = p.match(/^\/twemoji\/([0-9a-f]+(?:-[0-9a-f]+)*)\.svg$/);
    if (req.method === "GET" && twm && twm[1]) {
      const cp = twm[1];
      const cacheDir = path.join(PUBLIC_DIR, "twemoji");
      const file = path.join(cacheDir, `${cp}.svg`);
      const serve = (buf: Buffer) => {
        res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "public, max-age=31536000, immutable" });
        res.end(buf);
      };
      try { return serve(await fs.readFile(file)); } catch { /* miss → fetch */ }
      try {
        const r = await fetch(`https://cdn.jsdelivr.net/gh/jdecked/twemoji/assets/svg/${cp}.svg`);
        if (!r.ok) return sendJson(res, 404, { error: "icon not found" });
        const svg = Buffer.from(await r.arrayBuffer());
        await fs.mkdir(cacheDir, { recursive: true });
        await fs.writeFile(file, svg);
        return serve(svg);
      } catch {
        return sendJson(res, 502, { error: "icon fetch failed" });
      }
    }

    // ── Claude sign-in (lib/claude-login.ts): owner only, from Settings ─────
    if (p === "/api/claude-login" || p.startsWith("/api/claude-login/")) {
      if (user.role !== "owner") return sendJson(res, 403, { error: "owner only" });
      if (req.method === "GET" && p === "/api/claude-login") return sendJson(res, 200, await claudeLoginStatus());
      try {
        if (req.method === "POST" && p === "/api/claude-login/start") return sendJson(res, 200, await startClaudeLogin());
        if (req.method === "POST" && p === "/api/claude-login/code") {
          const body = await readBody(req, 4 * 1024);
          return sendJson(res, 200, await finishClaudeLogin(String(body.code ?? "")));
        }
      } catch (e) {
        return sendJson(res, 502, { error: e instanceof Error ? e.message : "Sign-in failed." });
      }
      return sendJson(res, 404, { error: "not found" });
    }

    // ── Settings (key/value) ───────────────────────────────────────────────
    // Tool-nav order — a per-user UI pref so the rail/chip order syncs across
    // devices (stored in the settings KV under user:<login>:nav.order).
    if (req.method === "GET" && p === "/api/nav-order") {
      const me = userFromRequest(req);
      const raw = allSettings()[`user:${me.login}:nav.order`];
      let order: string[] = [];
      if (typeof raw === "string") {
        try { const a = JSON.parse(raw); if (Array.isArray(a)) order = a.filter((x): x is string => typeof x === "string"); } catch {}
      }
      return sendJson(res, 200, { order });
    }
    if (req.method === "PUT" && p === "/api/nav-order") {
      const me = userFromRequest(req);
      const body = await readBody(req);
      const order = Array.isArray(body.order)
        ? (body.order as unknown[]).filter((x): x is string => typeof x === "string")
        : null;
      if (!order) return sendJson(res, 400, { error: "missing order" });
      setSetting(`user:${me.login}:nav.order`, JSON.stringify(order));
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === "GET" && p === "/api/settings") {
      return sendJson(res, 200, allSettings());
    }
    if (req.method === "PATCH" && p === "/api/settings") {
      // Body: { "<key>": value }. cockpit.theme is "light", "dark" or "auto".
      // The background of the Tools screen (the wallpaper behind the apps) is one value for each theme,
      // cockpit.tools_background.light and cockpit.tools_background.dark: "default", "stars" (faint gold stars on white, or
      // on near-black for dark), one of Mana's own photos (nature: "photo:ridges", "photo:sunset-hills",
      // "photo:green-hills", "photo:dunes", "photo:sea", "photo:blue-hour", "photo:milky-way", "photo:snow-peak",
      // "photo:desert-night"; mosques: "photo:hagia-sophia", "photo:suleymaniye", "photo:medina", "photo:putra",
      // "photo:sheikh-zayed", "photo:dome-of-the-rock", "photo:minarets", "photo:blue-tiles", "photo:camlica"), a colour
      // like "#3f5873" (the app names on it are white) or a picture in Mana's uploads, "/api/uploads/<id>.webp".
      // cockpit.tools_background.light_blur and .dark_blur soften a photo: 0 (sharp) to 100. GET /api/media lists the image
      // library; POST /api/media/pexels {id} adds a stock photo to it (GET /api/media/pexels?q= finds one) and
      // POST /api/media/generate {prompt, aspect:"1.91:1", large:true} makes one. Open screens change at once.
      const body = await readBody(req);
      const manaBefore = `${companionModel()}|${ownerName()}`;
      try {
        const background = backgroundChanges(body);
        if (background) {
          await saveBackground(background, { dir: UPLOAD_DIR, read: (file) => sharpestCopy(user, file) });
          publishLive(user.login, { type: "change", scope: "settings", origin: historyClient || null });
        }
      } catch (e) {
        return sendJson(res, e instanceof BackgroundError ? 400 : 500, { error: e instanceof Error ? e.message : String(e) });
      }
      for (const [k, v] of Object.entries(body)) if (!isBackgroundSetting(k)) setSetting(k, v as string | number | boolean);
      // Mana's warm model session keeps the model and name it started with, so a
      // change to either opens a new session on its next message.
      if (`${companionModel()}|${ownerName()}` !== manaBefore) {
        void companionReady.then(c => c.rotator.retire(c.conversationFor(), "settings changed")).catch(e => console.error("[companion] new session after a settings change failed:", e));
      }
      return sendJson(res, 200, allSettings());
    }

    // ── This week's commitments ────────────────────────────────────────────
    if (req.method === "GET" && p === "/api/week") {
      const week = (url.searchParams.get("week") || isoWeek()) as IsoWeek;
      // The current week fills in its repeating tasks the first time it's read.
      const current = week === isoWeek();
      if (current) write(() => spawnRecurring(week));
      const commitments = weeklyCommitments(week, { includeHidden: true });
      if (current && currentUser() === OWNER_LOGIN) syncPublisherProgress(week, commitments);
      return sendJson(res, 200, { week, commitments });
    }
    // The Google calendars are connected to the owner, not individual members.
    if (p === "/api/calendar" || p.startsWith("/api/calendar/")) {
      res.setHeader("cache-control", "private, no-store");
      if (user.role !== "owner") return sendJson(res, 403, { error: "owner only" });
    }
    // ── His meetings for a week (Google, through n8n; dev serves a sample) ──
    if (req.method === "GET" && p === "/api/calendar") {
      const raw = url.searchParams.get("week") || isoWeek();
      if (!/^\d{4}-W\d{2}$/.test(raw)) return sendJson(res, 400, { error: "bad week" });
      return sendJson(res, 200, await calendarWeek(raw as IsoWeek, { fresh: url.searchParams.get("fresh") === "1" }));
    }
    // Calendar changes for tools (the Mana MCP server). Same rules as the chat's markers.
    if (req.method === "GET" && p === "/api/calendar/upcoming") {
      const days = Math.min(31, Math.max(1, Number(url.searchParams.get("days")) || 7));
      return sendJson(res, 200, await upcomingMeetings(days));
    }
    if (req.method === "POST" && p === "/api/calendar/events") {
      const body = await readBody(req);
      try {
        const event = await createEvent({ account: parseAccount(body.account), title: String(body.title ?? ""), start: String(body.start ?? ""), end: String(body.end ?? ""), guests: parseGuests(body.guests ?? []), meet: body.meet === true, ...(body.notes ? { notes: String(body.notes) } : {}) });
        return sendJson(res, 200, { event });
      } catch (e) { return sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) }); }
    }
    const calEv = p.match(/^\/api\/calendar\/events\/(work|personal)\/([A-Za-z0-9_-]+)(\/answer)?$/);
    if (calEv) {
      const ref = `${calEv[1]}/${calEv[2]}`;
      try {
        if (req.method === "PATCH" && !calEv[3]) {
          const body = await readBody(req);
          return sendJson(res, 200, { event: await updateEvent(ref, { ...(body.start ? { start: String(body.start) } : {}), ...(body.end ? { end: String(body.end) } : {}), ...(body.title ? { title: String(body.title) } : {}) }) });
        }
        if (req.method === "DELETE" && !calEv[3]) return sendJson(res, 200, { cancelled: await cancelEvent(ref) });
        if (req.method === "POST" && calEv[3]) return sendJson(res, 200, { event: await answerInvite(ref, (await readBody(req)).answer) });
      } catch (e) { return sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) }); }
    }
    if (req.method === "POST" && p === "/api/commitments") {
      const body = await readBody(req);
      const id = write(() => createWeeklyCommitment({
        week: ((body.week as string) || isoWeek()) as IsoWeek,
        title: String(body.title || "").trim(),
        goalId: body.goalId ? Number(body.goalId) : null,
        keyResultId: body.keyResultId ? Number(body.keyResultId) : null,
        owner: body.owner === "agent" ? "agent" : "you",
        recurring: body.recurring === true
      }));
      if (!body.goalId && !body.keyResultId && body.keepOther !== true) fileUnassignedCommitment(id, String(body.title || ""));
      return sendJson(res, 200, { id });
    }
    const cm = p.match(/^\/api\/commitments\/(\d+)$/);
    if (req.method === "GET" && cm && cm[1]) {
      const row = getCommitment(Number(cm[1]));
      if (!row) return sendJson(res, 404, { error: "commitment not found" });
      return sendJson(res, 200, { commitment: row });
    }
    if (req.method === "PATCH" && cm && cm[1]) {
      const body = await readBody(req);
      if (body.weeklyDelta !== undefined || body.weeklyTarget !== undefined) {
        const delta = body.weeklyDelta === undefined ? 0 : body.weeklyDelta;
        const target = body.weeklyTarget;
        if (typeof delta !== "number" || (target !== undefined && typeof target !== "number")
          || !write(() => changeTaskProgress(Number(cm[1]), delta, target))) {
          return sendJson(res, 400, { error: "Expected a task with a step of ±1 or a target of 1–999" });
        }
        return sendJson(res, 200, { ok: true });
      }
      if (body.week !== undefined) {
        // Move to another ISO week (same row, links and done state kept).
        if (typeof body.week !== "string" || !/^\d{4}-W\d{2}$/.test(body.week)) {
          return sendJson(res, 400, { error: "week must look like 2026-W41" });
        }
        if (!write(() => carryCommitment(Number(cm[1]), body.week as IsoWeek))) {
          return sendJson(res, 409, { error: "The task could not move. The destination may already contain an occurrence." });
        }
      }
      if (body.owner !== undefined && body.owner !== "you" && body.owner !== "agent") {
        return sendJson(res, 400, { error: "owner must be you or agent" });
      }
      if (typeof body.done === "boolean") write(() => setCommitmentDone(Number(cm[1]), body.done as boolean));
      if (typeof body.recurring === "boolean") write(() => setCommitmentRecurring(Number(cm[1]), body.recurring as boolean));
      if (typeof body.hidden === "boolean") write(() => setCommitmentHidden(Number(cm[1]), body.hidden as boolean));
      // Forward any of title / goalId / keyResultId that came in the body,
      // including explicit null (means clear the link).
      const patch: { title?: string | null; goalId?: number | null; keyResultId?: number | null; owner?: "you" | "agent" } = {};
      if (body.progressSource === "publisher" || body.progressSource === "manual" || body.progressSource === null) {
        write(() => patchCommitment(Number(cm[1]), { progressSource: body.progressSource as "publisher" | "manual" | null }));
      }
      if (body.title !== undefined) patch.title = body.title as string | null;
      if (body.goalId !== undefined) patch.goalId = body.goalId ? Number(body.goalId) : null;
      if (body.keyResultId !== undefined) patch.keyResultId = body.keyResultId ? Number(body.keyResultId) : null;
      if (body.owner === "you" || body.owner === "agent") patch.owner = body.owner;
      if (Object.keys(patch).length) write(() => patchCommitment(Number(cm[1]), patch));
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && cm && cm[1]) {
      const removed = write(() => deleteCommitmentAndFuture(Number(cm[1])));
      return sendJson(res, 200, { ok: true, removed });
    }
    // How many tasks a pull would bring over (the pull button's count): the
    // same rule as the pull itself, so a repeating task is never offered.
    if (req.method === "GET" && p === "/api/commitments/carry-over") {
      const from = url.searchParams.get("from") as IsoWeek | null;
      const to = (url.searchParams.get("to") || isoWeek()) as IsoWeek;
      if (!from) return sendJson(res, 400, { ok: false, error: "from required" });
      return sendJson(res, 200, { count: carryableUndone(from, to).length });
    }
    if (req.method === "POST" && p === "/api/commitments/carry-over") {
      const body = await readBody(req);
      const to = ((body.to as string) || isoWeek()) as IsoWeek;
      const from = (body.from as string) as IsoWeek | undefined;
      if (!from) return sendJson(res, 400, { ok: false, error: "from required" });
      const moved = write(() => carryOverUndone(from, to));
      return sendJson(res, 200, { ok: true, moved });
    }
    const cReorderM = p.match(/^\/api\/commitments\/(\d+)\/reorder$/);
    if (req.method === "POST" && cReorderM && cReorderM[1]) {
      const body = await readBody(req);
      const idx = typeof body.targetIndex === "number" ? body.targetIndex : -1;
      if (idx < 0) return sendJson(res, 400, { ok: false, error: "targetIndex required" });
      write(() => reorderCommitment(Number(cReorderM[1]), idx));
      return sendJson(res, 200, { ok: true });
    }

    // Static
    if (req.method === "GET") return serveStatic(req, res, p);

    send(res, 404, "Not found");
  } catch (e) {
    sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
  }
}

// Signed in, but not on the list. Says who they're signed in as, because the
// usual cause is the wrong Google account, and offers the way to switch.
function sendNotMemberWall(res: http.ServerResponse, login: string, viaGoogle: boolean): void {
  const who = login.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const owner = ownerName() || OWNER.name;
  const switchLink = viaGoogle ? ` <a href="/cdn-cgi/access/logout" style="color:#71b2f7">Use another account</a>` : "";
  sendInviteWall(res, 403, `You're signed in as ${who}, which isn't on this Mana's member list. Ask ${owner} to add you.${switchLink}`);
}

// The invite-only wall shown to unidentified public visitors. Deliberately
// dull: no product tour, no login form, nothing to probe.
function sendInviteWall(res: http.ServerResponse, code: number, message: string): void {
  send(res, code, `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mana</title>
<style>body{font-family:-apple-system,system-ui,sans-serif;background:#0f1115;color:#e6e8ee;display:grid;place-items:center;min-height:100vh;margin:0}main{text-align:center;padding:2rem}h1{font-size:1.4rem;margin:0 0 .5rem}p{color:#9aa1af;font-size:.95rem;margin:0}</style>
</head><body><main><h1>Mana</h1><p>${message}</p></main></body></html>`, { "content-type": "text/html; charset=utf-8" });
}

// The Tailscale name and picture, kept per login so the Cloudflare door (which
// carries only an email) shows the same sidebar card.
const tailscaleProfileSeen = new Map<string, string>();
function rememberTailscaleProfile(req: http.IncomingMessage): void {
  const login = String(req.headers["tailscale-user-login"] || "").toLowerCase().trim();
  if (!login) return;
  const name = String(req.headers["tailscale-user-name"] || "").trim();
  const pic = String(req.headers["tailscale-user-profile-pic"] || "").trim();
  const seen = `${name}\n${pic}`;
  if (tailscaleProfileSeen.get(login) === seen) return;
  tailscaleProfileSeen.set(login, seen);
  if (name) setSetting(`user:${login}:tailscale_name`, name);
  if (pic) setSetting(`user:${login}:tailscale_pic`, pic);
}

// A local request that names no user counts as the owner; the memory server
// proves it with the owner file's cockpit token (lib/cockpit-token.ts). Others
// are logged, and refused once requireCockpitToken is on. The WhatsApp
// watcher's door checks its own secret (lib/whatsapp-actions.ts).
const cockpitTokenGate = createTokenGate({
  token: OWNER.cockpitToken,
  enforce: OWNER.requireCockpitToken,
  exempt: (p) => p.startsWith("/api/whatsapp/actions/"),
});

// Machine callers that bring their own credential: an extension's publicRoute
// (lib/extension-api.ts) answers them before sign-in, on either door, and
// checks the caller itself. Only API paths reach it.
async function answerPublic(req: http.IncomingMessage, res: http.ServerResponse, p: string): Promise<boolean> {
  if (!p.startsWith("/api/")) return false;
  try {
    // A fixed base: the Host header is the caller's to set.
    const url = new URL(req.url || "/", "http://localhost");
    return await routePublicExtensions({ req, res, url, path: p, sendJson, readBody });
  } catch (e) {
    console.error("[public route]", e);
    if (!res.headersSent) sendJson(res, 500, { error: "request failed" });
    else res.end();
    return true;
  }
}

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  // Only this machine (tailscale serve, the Cloudflare door, the Pro's own jobs)
  // may vouch for an identity or skip it (lib/local-origin.ts has the why).
  const fromHere = isFromThisMachine(req.socket.remoteAddress);
  if (!fromHere && dropForgedTailscaleHeaders(req.headers) > 0) {
    logAudit({ tool: "forged-identity-dropped", params: { from: req.socket.remoteAddress ?? null } });
  }
  rememberTailscaleProfile(req);
  const p = (req.url || "/").split("?")[0] || "/";
  // The status pill's "Sign in" after Cloudflare's sign-in ran out: by the time
  // this runs Access has signed him in again, so it only goes home.
  if (req.method === "GET" && p === "/signin") {
    res.writeHead(302, { location: "/", "cache-control": "no-store" });
    return void res.end();
  }
  if (await answerPublic(req, res, p)) return;
  // Wall: a request that arrived through a proxy (funnel, cloudflared, …) or
  // straight from another device (the home network, the tailnet) without a
  // tailscale identity gets nothing. Without this, the owner fallback below
  // would hand strangers the vault.
  const tsLogin = String(req.headers["tailscale-user-login"] || "").toLowerCase().trim();
  if (!tsLogin && (isPublicRequest(req) || !fromHere)) {
    if (p.startsWith("/api/")) return void sendJson(res, 401, { error: "sign-in required" });
    return sendInviteWall(res, 401, "Private cockpit.");
  }
  // From this machine with no user: the owner's own processes. Only the API
  // holds the owner's data; the app's static files don't. Dev is exempt: its
  // browser reaches the dev server on loopback with no user.
  if (!tsLogin && !DEV && p.startsWith("/api/")) {
    const verdict = cockpitTokenGate.check({ method: req.method, path: p, remote: normalizeAddress(req.socket.remoteAddress), token: req.headers[TOKEN_HEADER] });
    if (verdict === "refuse") return void sendJson(res, 401, { error: "cockpit token required" });
  }
  // An identity isn't enough: it has to be the owner or someone on the
  // Members list. Tailscale used to let anyone on the tailnet in.
  if (tsLogin) {
    const access = members.access(tsLogin);
    if (!access) {
      logAudit({ tool: "member-refused", params: { login: tsLogin, door: viaGoogleDoor.has(req) ? "google" : "tailscale" } });
      if (p.startsWith("/api/")) return void sendJson(res, 403, { error: "not a member" });
      return sendNotMemberWall(res, tsLogin, viaGoogleDoor.has(req));
    }
    if (access === "member") members.touch(tsLogin, viaGoogleDoor.has(req) ? "google" : "tailscale");
  }
  // Per-request user context for db.ts scoping. Identity is derived from
  // tailscale-injected headers; unknown local requests fall back to owner.
  const u = userFromRequest(req);
  // Planner writes (UI, MCP agents, scripts) all land here, so announce them
  // to the writer's open tabs once the response succeeds.
  const liveScope = liveScopeForPath(req.method, p);
  if (liveScope) {
    res.on("finish", () => {
      if (res.statusCode >= 300) return;
      const origin = String(req.headers["x-mana-client"] || "").slice(0, 64) || null;
      publishLive(u.login, { type: "change", scope: liveScope, origin });
    });
  }
  void runAsUser(u.login, () => route(req, res));
}

// The Cloudflare door (lib/cf-access.ts has the why). cloudflared forwards
// Mana's hostname here and nowhere else. Every Tailscale-* header a client
// sent is dropped and Cloudflare Access's signed token must verify; the
// request then carries that email exactly as Tailscale serve would have set
// it, and handleRequest lets in only the owner and active members.
// Off unless MANA_CF_ACCESS_TEAM, MANA_CF_ACCESS_AUD and MANA_TUNNEL_PORT are all set.
const tunnelDoor = DEV ? null : accessConfigFromEnv();
if (tunnelDoor) {
  const verifier = new AccessVerifier(tunnelDoor);
  const mcp = cloudflareMcp(tunnelDoor.team, VAULT_ROOT, PORT);
  http.createServer((req, res) => {
    const p = (req.url || "/").split("?")[0] || "/";
    if (p === MCP_PATH) {
      void mcp(req, res).catch(() => {
        if (!res.headersSent) sendJson(res, 500, { error: "Mana MCP failed" });
        else res.end();
      });
      return;
    }
    for (const k of Object.keys(req.headers)) if (k.startsWith("tailscale-")) delete req.headers[k];
    void verifier.verify(accessToken(req.headers)).then((who) => {
      if (!who) {
        // A machine route's path comes through Access unsigned (a Bypass policy): the route checks its own credential.
        if (p.startsWith("/api/")) return void answerPublic(req, res, p).then((answered) => { if (!answered) sendJson(res, 401, { error: "sign-in required" }); });
        return sendInviteWall(res, 401, "Private cockpit.");
      }
      // Who may come in is decided in handleRequest, from the Members list,
      // the same check the Tailscale door gets.
      viaGoogleDoor.add(req);
      req.headers["tailscale-user-login"] = who.email;
      const name = getSetting(`user:${who.email}:tailscale_name`);
      const pic = getSetting(`user:${who.email}:tailscale_pic`);
      if (name) req.headers["tailscale-user-name"] = name;
      if (pic) req.headers["tailscale-user-profile-pic"] = pic;
      void handleRequest(req, res);
    }, () => void sendJson(res, 500, { error: "sign-in check failed" }));
  }).listen(tunnelDoor.port, "127.0.0.1", () => {
    console.log(`  cloudflare door: http://127.0.0.1:${tunnelDoor.port} (Access team ${tunnelDoor.team})`);
  });
}

http.createServer(handleRequest).listen(PORT, HOST, () => {
  watchProjectNotes(VAULT_ROOT, () => publishLive(OWNER_LOGIN, { type: "change", scope: "projects", origin: null }));
  if (DEV) return startDev();
  console.log(`Mana cockpit running at http://${HOST}:${PORT}`);
  console.log(`  vault: ${VAULT_ROOT}`);
  console.log(`  owner: ${OWNER.login}, ${OWNER.timeZone} (${OWNER.file ?? "env only"})`);
  console.log(`  cockpit token: ${!OWNER.cockpitToken ? "none set, so every local request without a user is logged as [cockpit-token]" : OWNER.requireCockpitToken ? "required" : "report-only, local requests without a user or token are logged as [cockpit-token]"}`);
  // The office's weekly shifts stopped on 2026-11-21: it works at its desks now (extensions/newsroom/tool/poller.mjs).
  // Backfill emojis for items added before the feature existed. Free keyword
  // map first; the LLM pass fills whatever it couldn't (spices, brand names,
  // some non-English). Idempotent — only touches rows with no emoji yet.
  try {
    const { filled, remaining } = backfillGroceryEmojis();
    if (filled || remaining) console.log(`  grocery emoji backfill: ${filled} mapped, ${remaining} queued for LLM`);
    if (remaining) scheduleGroceryEmojiFill();
  } catch (e) {
    console.warn("grocery emoji backfill failed:", e);
  }
  // Publisher auto-drafting stays off: unattended drafts invented incidents
  // (2026-07). Drafts start from the owner now. Metrics still sync.
  startPublisherMetricsTick(OWNER_LOGIN);
  // His public LinkedIn posts to the website, for its chat assistant (lib/publisher-site.ts).
  startLinkedInSiteSync(OWNER_LOGIN);
  startPublisherScheduler(OWNER_LOGIN, { uploadDir: UPLOAD_DIR });
  // Hourly dead-man check: cards memory jobs with no recent success.
  startJobWatch(OWNER_LOGIN);
  // The extensions' own loops and timers (lib/extensions.ts).
  startExtensions({ ownerLogin: OWNER_LOGIN, notify: (a) => runAsUser(OWNER_LOGIN, () => notify(a)), notesDir: notesRootFor(ownerUser()) });
  // Memory index: full reconcile now, then an mtime reconcile every 10 min.
  startMemoryMaintenance(VAULT_ROOT);
  // Load the embedding model now, not on his first message after a restart.
  warmEmbeddings();
});

// Dev mode starts none of the loops above. Each one is named here so the
// banner says exactly what's off; keep this list in step with the block above.
function startDev(): void {
  devSkip("newsroom schedule (30s tick, starts the office's weekly shifts)");
  devSkip("grocery emoji backfill and its LLM fill");
  devSkip("publisher metrics tick (6h, LinkedIn metrics)");
  devSkip("publisher scheduler (60s, publishes due drafts)");
  devSkip("job watch (hourly dead-man check)");
  for (const s of extensionDevSkips()) devSkip(s);
  devSkip("memory maintenance (Qdrant reconcile now and every 10 min)");
  devSkip("embedding model warm-up");
  console.log(devBanner({
    url: `http://${HOST}:${PORT}`,
    code: PATHS.code,
    vault: VAULT_ROOT,
    db: PATHS.db,
    uploads: UPLOAD_DIR,
  }));
}
