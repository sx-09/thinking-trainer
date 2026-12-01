/* =========================================================
   思维训练 · 引擎 + 界面
   纯本地：localStorage 持久化，hash 路由，双击 index.html 即可运行
   ========================================================= */

/* =========================================================
   一、状态与持久化
   ========================================================= */
const LS_PREFIX = "tt.";
const LS_KEYS = {
  first_answers: LS_PREFIX + "first_answers",
  attempts: LS_PREFIX + "attempts",
  user_medals: LS_PREFIX + "user_medals",
  anomaly_log: LS_PREFIX + "anomaly_log",
  see_state: LS_PREFIX + "see_state",
};

let state = loadState();

function defaultState() {
  return {
    first_answers: {},   // { questionId: {chosen,is_correct,duration_ms,abnormal,submitted_at,attempt_no} }
    attempts: {},        // { questionId: [ {attempt_no,chosen,is_correct,duration_ms,submitted_at} ] }
    user_medals: {},     // { medalCode: {grade,first_achieved_at,grade_updated_at,mint_no,snapshot_json} }
    anomaly_log: [],     // [ {questionId,reason,detected_at,resolved,appeal_note} ]
    see_state: { exposed: [], remediated: {} },  // 照见牌状态
  };
}

function loadState() {
  const s = defaultState();
  try {
    for (const k of Object.values(LS_KEYS)) {
      const raw = localStorage.getItem(k);
      if (raw != null) {
        const key = k.slice(LS_PREFIX.length);
        s[key] = JSON.parse(raw);
      }
    }
  } catch (e) {
    // localStorage 不可用（如某些 file:// 环境）时退回内存，仍可运行
    console.warn("localStorage 不可用，进度将无法跨会话保存：", e);
  }
  return s;
}

function saveState() {
  try {
    for (const k of Object.values(LS_KEYS)) {
      const key = k.slice(LS_PREFIX.length);
      localStorage.setItem(k, JSON.stringify(state[key]));
    }
  } catch (e) {
    console.warn("保存失败：", e);
  }
}

/* =========================================================
   二、题目工具
   ========================================================= */
function findQuestion(id) {
  return QUESTIONS.find(q => q.question_id === id);
}
function coreQuestions(chapterCode) {
  return QUESTIONS.filter(q => q.pool === "core" && q.chapter_code === chapterCode)
    .sort((a, b) => a.question_id.localeCompare(b.question_id));
}
function boardChapters(blockId) {
  return Object.values(CHAPTERS).filter(c => c.board === blockId).map(c => c.code);
}
function blockCoreQuestions(blockId) {
  const chs = boardChapters(blockId);
  return QUESTIONS.filter(q => q.pool === "core" && chs.includes(q.chapter_code));
}
function variantQuestions(chapterCode) {
  return QUESTIONS.filter(q => q.pool === "variant" && q.chapter_code === chapterCode);
}

function judgeAnswer(q, chosen) {
  const ck = [...q.correct_key].sort();
  const ch = [...chosen].sort();
  if (q.type === "multi") {
    if (ch.length !== ck.length) return false;
    return ch.every((x, i) => x === ck[i]);
  }
  return ch.length === 1 && ch[0] === ck[0];
}

/* =========================================================
   三、作答提交（双轨计分核心）
   ========================================================= */
function pushAttempt(questionId, chosen, isCorrect, durationMs) {
  if (!state.attempts[questionId]) state.attempts[questionId] = [];
  const list = state.attempts[questionId];
  const attemptNo = list.length + 1;
  list.push({
    attempt_no: attemptNo,
    chosen, is_correct: isCorrect, duration_ms: durationMs,
    submitted_at: Date.now(),
  });
}

function hasLaterCorrect(questionId) {
  const list = state.attempts[questionId] || [];
  return list.some(a => a.is_correct);
}

function submitAnswer(questionId, chosen, durationMs) {
  const q = findQuestion(questionId);
  if (!q) return null;
  const isCorrect = judgeAnswer(q, chosen);
  const fa = state.first_answers;
  let isFirst = false;

  if (q.pool === "variant") {
    // 变式题：只存 attempts，不进首次快照、不参与判定
    pushAttempt(questionId, chosen, isCorrect, durationMs);
  } else {
    if (fa[questionId]) {
      // 首次快照不可覆盖 → 记入补正（attempts）
      pushAttempt(questionId, chosen, isCorrect, durationMs);
    } else {
      isFirst = true;
      const abnormal = (q.type === "single" && durationMs < 5000);
      fa[questionId] = {
        chosen, is_correct: isCorrect, duration_ms: durationMs,
        abnormal, submitted_at: Date.now(), attempt_no: 1,
      };
      if (abnormal) {
        state.anomaly_log.push({
          questionId, reason: "fast_single", detected_at: Date.now(),
          resolved: false, appeal_note: "",
        });
      }
      // 照见牌状态：记录首答错误（暴露）
      if (!isCorrect) {
        const seeIds = currentSeeGroup();
        if (seeIds.includes(questionId) && !state.see_state.exposed.includes(questionId)) {
          state.see_state.exposed.push(questionId);
        }
      }
    }
  }

  // 照见牌状态：记录补正
  if (isCorrect && currentSeeGroup().includes(questionId)) {
    state.see_state.remediated[questionId] = true;
  }

  const score = recalcBaseScore();
  const minted = checkAllMedals();
  saveState();

  return { isCorrect, isFirst, baseScore: score, minted, abnormal: fa[questionId] ? fa[questionId].abnormal : false };
}

/* 基础分：核心题 首次答对×10 + 补正答对×3，满分 3600 */
function recalcBaseScore() {
  let firstCorrect = 0, corrected = 0;
  for (const q of QUESTIONS) {
    if (q.pool !== "core") continue;
    const fa = state.first_answers[q.question_id];
    if (!fa) continue;
    if (fa.is_correct) firstCorrect++;
    else if (hasLaterCorrect(q.question_id)) corrected++;
  }
  return firstCorrect * 10 + corrected * 3;
}

/* 首次答对数（判定分分子） */
function firstCorrectCount(list) {
  return list.filter(q => {
    const fa = state.first_answers[q.question_id];
    return fa && fa.is_correct;
  }).length;
}

/* =========================================================
   四、奖牌判定
   ========================================================= */
function currentSeeGroup() {
  const m = MEDAL_BY_CODE["SEE"];
  return (m.group || []).filter(Boolean);
}

function chapterStar(correct) {
  if (correct >= 18) return 3;
  if (correct >= 14) return 2;
  if (correct >= 10) return 1;
  return 0;
}
function sectionGrade(correct) {
  if (correct >= 57) return "gold";
  if (correct >= 54) return "silver";
  if (correct >= 36) return "bronze";
  return "unranked";
}
const GRADE_RANK = { unranked: 0, 0: 0, bronze: 1, silver: 2, gold: 3, 1: 1, 2: 2, 3: 3 };

function judgeMedal(medal) {
  const fa = state.first_answers;

  switch (medal.series) {
    case "chapter": {
      const qs = coreQuestions(medal.chapter);
      if (qs.length === 0 || qs.length < 20) return null; // 需完整 20 题
      if (!qs.every(q => fa[q.question_id])) return null; // 完成即铸
      return { grade: chapterStar(firstCorrectCount(qs)) };
    }
    case "section": {
      const qs = blockCoreQuestions(medal.block);
      if (qs.length === 0 || qs.length < 60) return null;
      if (!qs.every(q => fa[q.question_id])) return null;
      const g = sectionGrade(firstCorrectCount(qs));
      if (g === "unranked") return null; // 未入档不铸
      return { grade: g };
    }
    case "same_source": {
      const ids = Object.values(medal.slots).filter(Boolean);
      if (ids.length < 4) return null;
      if (!ids.every(id => fa[id] && fa[id].is_correct)) return null;
      return { grade: "bronze" };
    }
    case "mirror": {
      const { forward, reverse } = medal.pair || {};
      if (!forward || !reverse) return null;
      if (!(fa[forward] && fa[forward].is_correct)) return null;
      if (!(fa[reverse] && fa[reverse].is_correct)) return null;
      return { grade: "bronze" };
    }
    case "growth": {
      const ids = (medal.chain || []).filter(Boolean);
      if (ids.length < 4) return null;
      if (!ids.every(id => fa[id] && fa[id].is_correct)) return null;
      return { grade: "bronze" };
    }
    case "slow": {
      for (const ch of Object.values(CHAPTERS)) {
        const qs = coreQuestions(ch.code);
        if (qs.length < 20) continue;
        const correct = firstCorrectCount(qs);
        const hasAbnormal = qs.some(q => fa[q.question_id] && fa[q.question_id].abnormal);
        if (correct >= 18 && !hasAbnormal) return { grade: "bronze" };
      }
      return null;
    }
    case "nofail": {
      for (const b of BOARDS) {
        const qs = blockCoreQuestions(b.id);
        if (qs.length < 60) continue;
        if (qs.every(q => fa[q.question_id] && fa[q.question_id].is_correct)) {
          return { grade: "bronze" };
        }
      }
      return null;
    }
    case "see": {
      const ids = medal.group.filter(Boolean);
      if (ids.length < 3) return null;
      const wrongFirst = ids.filter(id => fa[id] && fa[id].is_correct === false);
      const allNowCorrect = ids.every(id => {
        const f = fa[id];
        if (f && f.is_correct) return true;
        return state.see_state.remediated[id] === true;
      });
      if (wrongFirst.length >= 3 && allNowCorrect) return { grade: "bronze" };
      return null;
    }
    case "crown": {
      let golds = 0;
      for (const b of BOARDS) {
        const qs = blockCoreQuestions(b.id);
        if (qs.length < 60) return null;
        if (firstCorrectCount(qs) >= 57) golds++;
      }
      if (golds < 6) return null;
      const hiddenCount = MEDAL_CATALOG.filter(m => m.hidden && m.code !== "CROWN" && state.user_medals[m.code]).length;
      if (hiddenCount < 3) return null;
      const abnormalCount = Object.values(fa).filter(x => x.abnormal).length;
      if (abnormalCount > 0) return null;
      return { grade: "gold" };
    }
  }
  return null;
}

function checkAllMedals() {
  const minted = [];
  for (const medal of MEDAL_CATALOG) {
    const result = judgeMedal(medal);
    if (!result) continue;
    const existing = state.user_medals[medal.code];
    if (!existing) {
      state.user_medals[medal.code] = {
        grade: result.grade,
        first_achieved_at: Date.now(),
        grade_updated_at: Date.now(),
        mint_no: "M" + Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 0xffff).toString(16).toUpperCase(),
        snapshot_json: { medal: medal.code },
      };
      minted.push({ code: medal.code, name: medal.name, grade: result.grade, first: true });
    } else {
      // 品质只升不降
      if (GRADE_RANK[result.grade] > GRADE_RANK[existing.grade]) {
        existing.grade = result.grade;
        existing.grade_updated_at = Date.now();
        minted.push({ code: medal.code, name: medal.name, grade: result.grade, first: false });
      }
    }
  }
  return minted;
}

/* =========================================================
   五、路由
   ========================================================= */
function route() {
  const hash = location.hash || "#/";
  const parts = hash.replace(/^#\//, "").split("/");
  // parts[0] = 段，后续为参数
  const seg = parts[0] || "";

  // 给 body 打标记，用于切换不同页面背景
  document.body.setAttribute("data-route",
    seg === "chapter" && parts[2] === "question" ? "question"
    : (seg === "" || seg === "home") ? "home"
    : seg
  );

  if (seg === "" || seg === "home") return renderHome();
  if (seg === "board") return renderBoard(parts[1]);
  if (seg === "chapter") {
    // #/chapter/A1 或 #/chapter/A1/question/A1-03 或 #/chapter/A1/result
    if (parts[2] === "question") return renderQuestion(parts[3]);
    if (parts[2] === "result") return renderChapterResult(parts[1]);
    return renderChapter(parts[1]);
  }
  if (seg === "medals") return renderMedals();
  if (seg === "medal") return openMedalModal(parts[1]);
  if (seg === "advanced") return renderAdvanced();
  if (seg === "admin") return renderAdmin();
  return renderHome();
}

window.addEventListener("hashchange", route);

function go(hash) {
  location.hash = hash;
}

/* =========================================================
   六、渲染辅助
   ========================================================= */
const $app = () => document.getElementById("app");
const $modal = () => document.getElementById("modal");

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function boardColor(boardId) {
  const colors = { A: "#2563eb", B: "#7c3aed", C: "#0891b2", D: "#ea580c", E: "#059669", F: "#db2777" };
  return colors[boardId] || "#64748b";
}

function boardIcon(boardId) {
  const icons = {
    A: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M24 5v6"/><path d="M9 13h30"/><path d="M14 13l-3.5 10a5.5 5.5 0 0 0 11 0L18 13"/><path d="M34 13l-3.5 10a5.5 5.5 0 0 0 11 0L38 13"/></svg>`,
    B: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M24 6a10 10 0 0 1 6 18c-1.4 1.1-2 2.4-2 3.8h-8c0-1.4-.6-2.7-2-3.8A10 10 0 0 1 24 6z"/><path d="M20 32h8"/><path d="M21 36h6"/></svg>`,
    C: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="24" cy="24" r="4.5"/><circle cx="8" cy="12" r="3"/><circle cx="40" cy="10" r="3"/><circle cx="10" cy="40" r="3"/><circle cx="40" cy="40" r="3"/><path d="M11 14l9.5 7M37 12l-10 8M13 37l8-9.5M36 37l-9.5-9.5"/></svg>`,
    D: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="30" height="30" rx="6"/><circle cx="19" cy="19" r="2" fill="currentColor" stroke="none"/><circle cx="29" cy="19" r="2" fill="currentColor" stroke="none"/><circle cx="24" cy="24" r="2" fill="currentColor" stroke="none"/><circle cx="19" cy="29" r="2" fill="currentColor" stroke="none"/><circle cx="29" cy="29" r="2" fill="currentColor" stroke="none"/></svg>`,
    E: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 40h36"/><path d="M10 33l8-12 8 6 8-16 8 9"/></svg>`,
    F: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 24c5-8.5 12-13 19-13s14 4.5 19 13c-5 8.5-12 13-19 13S10 32.5 5 24z"/><circle cx="24" cy="24" r="5.5"/></svg>`,
  };
  return icons[boardId] || "";
}

function advIcon(kind) {
  const icons = {
    mirror: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 18h28M32 12l6 6-6 6"/><path d="M40 30H12M16 24l-6 6 6 6"/></svg>`,
    growth: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 38l10-10 7 7L38 14"/><path d="M32 14h6v6"/></svg>`,
    see: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 24c5-8.5 12-13 19-13s14 4.5 19 13c-5 8.5-12 13-19 13S10 32.5 5 24z"/><circle cx="24" cy="24" r="5.5"/><path d="M29 13l3.5-3.5"/></svg>`,
  };
  return icons[kind] || "";
}

function gradeLabel(grade) {
  return { bronze: "铜", silver: "银", gold: "金" }[grade] || "—";
}
function starLabel(star) {
  return "★".repeat(star) + "☆".repeat(3 - star);
}

function header() {
  const totalCorrect = firstCorrectCount(QUESTIONS.filter(q => q.pool === "core"));
  const baseScore = recalcBaseScore();
  const earned = Object.keys(state.user_medals).length;
  return `
  <header class="topbar">
    <a class="brand" href="#/">${esc(COPY.appName)}</a>
    <div class="topstats">
      <span class="chip">基础分 ${baseScore}<small>/3600</small></span>
      <span class="chip">首答对 ${totalCorrect}<small>/360</small></span>
      <span class="chip">奖牌 ${earned}<small>/43</small></span>
    </div>
    <nav class="topnav">
      <a href="#/">首页</a>
      <a href="#/advanced">进阶</a>
      <a href="#/medals">奖牌墙</a>
      <a href="#/admin">后台</a>
    </nav>
  </header>`;
}

/* =========================================================
   七、页面：首页
   ========================================================= */
function renderHome() {
  let html = header();
  html += `<main class="container"><h1>${esc(COPY.appName)}</h1>
    <p class="tagline">${esc(COPY.tagline)}</p>`;

  // 进度概览
  html += `<section class="progress-card">
    <div class="progress-big">
      <div class="ring" style="--p:${Math.round((recalcBaseScore() / 3600) * 100)}">
        <div class="ring-num">${recalcBaseScore()}<small>/3600</small></div>
      </div>
      <div class="progress-meta">
        <div class="meta-line">首答对 <b>${firstCorrectCount(QUESTIONS.filter(q => q.pool === "core"))}</b> / 360 题</div>
        <div class="meta-line">已获奖牌 <b>${Object.keys(state.user_medals).length}</b> / 43 枚</div>
        <div class="meta-actions">
          <button class="btn" onclick="exportData()">${esc(COPY.exportTitle)}</button>
          <button class="btn ghost" onclick="importData()">${esc(COPY.importTitle)}</button>
        </div>
      </div>
    </div>
  </section>`;

  // 板块
  html += `<section class="boards">`;
  for (const b of BOARDS) {
    const chs = boardChapters(b.id).map(c => CHAPTERS[c]);
    const allDone = boardChapters(b.id).map(c => coreQuestions(c)).every(qs => qs.length >= 20 && qs.every(q => state.first_answers[q.question_id]));
    const doneCh = chs.filter(c => {
      const qs = coreQuestions(c.code);
      return qs.length >= 20 && qs.every(q => state.first_answers[q.question_id]);
    }).length;
    const correct = firstCorrectCount(blockCoreQuestions(b.id));
    const medal = state.user_medals["MED-" + b.id];
    html += `<a class="board-card" style="--c:${boardColor(b.id)}" href="#/board/${b.id}">
      <span class="board-icon">${boardIcon(b.id)}</span>
      <div class="board-head">
        <h2>${esc(b.name)}</h2>
        <span class="board-medal">${medal ? gradeLabel(medal.grade) : "—"}</span>
      </div>
      <p class="board-desc">${esc(b.desc)}</p>
      <div class="board-chs">${chs.map(c => `<span class="mini-ch ${doneCh ? "" : ""}">${esc(c.name)}</span>`).join("")}</div>
      <div class="board-foot">
        <span>章节 ${doneCh}/3</span>
        <span>首答对 ${correct}/60</span>
      </div>
    </a>`;
  }
  html += `</section>`;

  // 入口
  html += `<section class="quick-links">
    <a href="#/medals" class="quick-link">🏅 奖牌墙</a>
    <a href="#/advanced" class="quick-link">🧭 进阶训练（镜像 · 成长链 · 照见）</a>
  </section></main>`;
  $app().innerHTML = html;
}

/* =========================================================
   八、页面：板块
   ========================================================= */
function renderBoard(boardId) {
  const b = BOARDS.find(x => x.id === boardId);
  if (!b) { go("#/"); return; }
  let html = header();
  html += `<main class="container">
    <a class="back" href="#/">← 返回首页</a>
    <h1 style="color:${boardColor(boardId)}">${esc(b.name)}</h1>
    <p class="tagline">${esc(b.desc)}</p>`;
  html += `<section class="boards">`;
  for (const c of boardChapters(b.id)) {
    const ch = CHAPTERS[c];
    const qs = coreQuestions(c);
    const done = qs.length >= 20 && qs.every(q => state.first_answers[q.question_id]);
    const answered = qs.filter(q => state.first_answers[q.question_id]).length;
    const correct = firstCorrectCount(qs);
    const badge = state.user_medals[chapterBadgeCode(c)];
    const star = badge ? badge.grade : null;
    html += `<a class="chapter-card" href="#/chapter/${c}" style="--c:${boardColor(boardId)}">
      <div class="chapter-head">
        <h2>${esc(ch.name)}</h2>
        <span class="star">${star != null ? starLabel(star) : "未完成"}</span>
      </div>
      <p class="chapter-goal">${esc(ch.goal)}</p>
      <div class="chapter-bar"><div class="fill" style="width:${(answered / 20) * 100}%"></div></div>
      <div class="chapter-foot"><span>已答 ${answered}/20</span><span>首答对 ${correct}</span></div>
    </a>`;
  }
  html += `</section></main>`;
  $app().innerHTML = html;
}

function chapterBadgeCode(chapterCode) {
  for (const [code, [ch]] of Object.entries(CHAPTER_BADGES)) {
    if (ch === chapterCode) return code;
  }
  return null;
}

/* =========================================================
   九、页面：章节（题列表）
   ========================================================= */
function renderChapter(chapterCode) {
  const ch = CHAPTERS[chapterCode];
  if (!ch) { go("#/"); return; }
  const b = BOARDS.find(x => x.id === ch.board);
  const qs = coreQuestions(chapterCode);
  const vars = variantQuestions(chapterCode);
  const done = qs.length >= 20 && qs.every(q => state.first_answers[q.question_id]);
  const correct = firstCorrectCount(qs);
  const badge = state.user_medals[chapterBadgeCode(chapterCode)];

  let html = header();
  html += `<main class="container">
    <a class="back" href="#/board/${ch.board}">← ${esc(b.name)}</a>
    <h1>${esc(ch.name)}</h1>
    <p class="tagline">${esc(ch.goal)}</p>
    <div class="chapter-summary">
      ${badge ? `<span class="badge-earned">徽章：${esc(badge && MEDAL_BY_CODE[chapterBadgeCode(chapterCode)] ? MEDAL_BY_CODE[chapterBadgeCode(chapterCode)].name : "")} ${starLabel(badge.grade)}</span>` : ""}
      <span>首答对 ${correct}/20</span>
      <span>${done ? "已完成" : "进行中"}</span>
    </div>`;

  html += `<section class="qlist">`;
  for (const q of qs) {
    const fa = state.first_answers[q.question_id];
    let status = "unanswered";
    if (fa) status = fa.is_correct ? "correct" : "wrong";
    html += `<a class="qitem ${status}" href="#/chapter/${chapterCode}/question/${q.question_id}">
      <span class="qid">${esc(q.question_id)}</span>
      <span class="qtag">${q.type === "multi" ? "多选" : "单选"}</span>
      <span class="qstem">${esc(q.stem)}</span>
      <span class="qstatus">${fa ? (fa.is_correct ? "✓" : "✗") : "·"}</span>
    </a>`;
  }
  for (const q of vars) {
    html += `<a class="qitem variant" href="#/chapter/${chapterCode}/question/${q.question_id}">
      <span class="qid">${esc(q.question_id)}</span>
      <span class="qtag">变式</span>
      <span class="qstem">${esc(q.stem)}</span>
      <span class="qstatus">›</span>
    </a>`;
  }
  html += `</section>`;

  if (done) {
    html += `<a class="btn big" href="#/chapter/${chapterCode}/result">查看本章结算 →</a>`;
  }
  html += `</main>`;
  $app().innerHTML = html;
}

/* =========================================================
   十、页面：答题
   ========================================================= */
let questionStartAt = 0;
let currentQuestionId = null;

function renderQuestion(questionId) {
  const q = findQuestion(questionId);
  if (!q) { go("#/"); return; }
  currentQuestionId = questionId;
  questionStartAt = Date.now();

  const ch = q.chapter_code ? CHAPTERS[q.chapter_code] : null;
  const fa = state.first_answers[questionId];
  const attempts = state.attempts[questionId] || [];

  let html = header();
  html += `<main class="container narrow">`;
  if (ch) html += `<a class="back" href="#/chapter/${ch.code}">← ${esc(ch.name)}</a>`;
  else html += `<a class="back" href="#/advanced">← 进阶训练</a>`;

  html += `<div class="question-card">
    <div class="qmeta">
      <span class="qid">${esc(q.question_id)}</span>
      ${q.type === "multi" ? '<span class="qtag multi">多选</span>' : '<span class="qtag">单选</span>'}
      ${q.pool !== "core" ? `<span class="qtag pool">${esc(q.pool)}</span>` : ""}
      ${q.tags ? q.tags.map(t => `<span class="qtag dim">${esc(t)}</span>`).join("") : ""}
    </div>
    <div class="stem">${esc(q.stem)}</div>
    <div class="options" id="options">`;
  q.options.forEach(o => {
    html += `<label class="option" data-k="${esc(o.k)}">
      <input type="${q.type === "multi" ? "checkbox" : "radio"}" name="opt" value="${esc(o.k)}">
      <span class="opt-k">${esc(o.k)}</span><span class="opt-t">${esc(o.t)}</span>
    </label>`;
  });
  html += `</div>
    <div class="actions">
      <button class="btn big" onclick="onSubmitAnswer()">提交</button>
    </div>
    <div id="resultBox"></div>
  </div>`;

  if (fa) {
    html += `<div class="redo-note">你已首次作答：<b>${fa.is_correct ? "答对" : "答错"}</b>。下面可重做（计入补正，不影响首次判定）。</div>`;
  }
  html += `</main>`;
  $app().innerHTML = html;
}

function onSubmitAnswer() {
  const q = findQuestion(currentQuestionId);
  if (!q) return;
  const checked = [...document.querySelectorAll('#options input:checked')].map(i => i.value);
  if (checked.length === 0) {
    alert("请先选择答案");
    return;
  }
  const durationMs = Date.now() - questionStartAt;
  const r = submitAnswer(q.question_id, checked, durationMs);

  // 显示反馈
  const box = document.getElementById("resultBox");
  const correctText = r.isCorrect ? "✓ 答对了" : "✗ 答错了";
  let html = `<div class="result ${r.isCorrect ? "ok" : "bad"}">
    <div class="result-head">${correctText}${r.isFirst ? "" : "（补正）"}</div>`;
  if (r.abnormal) html += `<div class="abnormal-note">作答过快（<5 秒），本次不计入“慢想/顶牌”的干净判定。</div>`;
  html += `<div class="feedback">${esc(q.feedback)}</div>`;
  html += `<div class="result-foot">基础分 ${r.baseScore} / 3600</div>`;
  if (r.minted.length) {
    html += `<div class="mint-toast">`;
    for (const m of r.minted) {
      html += `<div class="mint-line">🏅 ${m.first ? "获得" : "升级"}「${esc(m.name)}」</div>`;
    }
    html += `</div>`;
  }
  html += `<div class="actions">
    <button class="btn ghost" onclick="doRedo()">重做本题</button>
    ${nextQuestionLink(q) ? `<a class="btn" href="#/chapter/${q.chapter_code}/question/${nextQuestionLink(q)}">下一题 →</a>` : ""}
    ${q.chapter_code ? `<a class="btn ghost" href="#/chapter/${q.chapter_code}">返回章节</a>` : `<a class="btn ghost" href="#/advanced">返回进阶</a>`}
  </div></div>`;
  box.innerHTML = html;
}

function doRedo() {
  renderQuestion(currentQuestionId);
}

function nextQuestionLink(q) {
  if (!q.chapter_code) return null;
  const qs = coreQuestions(q.chapter_code);
  const idx = qs.findIndex(x => x.question_id === q.question_id);
  if (idx >= 0 && idx + 1 < qs.length) return qs[idx + 1].question_id;
  return null;
}

/* =========================================================
   十一、页面：章节结算
   ========================================================= */
function renderChapterResult(chapterCode) {
  const ch = CHAPTERS[chapterCode];
  if (!ch) { go("#/"); return; }
  const qs = coreQuestions(chapterCode);
  const correct = firstCorrectCount(qs);
  const badgeCode = chapterBadgeCode(chapterCode);
  const badge = state.user_medals[badgeCode];

  let html = header();
  html += `<main class="container narrow">
    <a class="back" href="#/chapter/${chapterCode}">← 返回章节</a>
    <h1>${esc(ch.name)} · 结算</h1>
    <div class="result-panel">
      <div class="big-num">${correct}<small>/20</small></div>
      <div class="result-desc">首次答对 ${correct} 题</div>
      ${badge ? `<div class="badge-big">🏅 ${esc(MEDAL_BY_CODE[badgeCode].name)} ${starLabel(badge.grade)}</div>` : `<div class="badge-big muted">未达成徽章</div>`}
      <div class="hint">基础分贡献：${correct * 10}（首次答对×10）</div>
    </div>
    <a class="btn big" href="#/">回到首页</a>
  </main>`;
  $app().innerHTML = html;
}

/* =========================================================
   十二、页面：奖牌墙
   ========================================================= */
function seriesGlyph(series) {
  return { chapter: "★", section: "◆", same_source: "⬡", mirror: "⇄", growth: "↗", slow: "⏳", nofail: "✓", see: "◉", crown: "♛" }[series] || "★";
}
function medalSvg(m, earned) {
  const on = !!earned;
  const ribbon = on ? "#d97706" : "#475569";
  const medalFill = on ? "#fbbf24" : "#1e293b";
  const medalRing = on ? "#b45309" : "#64748b";
  const innerFill = on ? "#f59e0b" : "#0f172a";
  const innerRing = on ? "#d97706" : "#475569";
  const glyph = on ? "#fff7ed" : "#94a3b8";
  return `<svg viewBox="0 0 60 72" width="54" height="64" aria-hidden="true">
    <path d="M20 12 L30 26 L40 12 L38 20 L30 32 L22 20 Z" fill="${ribbon}"/>
    <circle cx="30" cy="44" r="19" fill="${medalFill}" stroke="${medalRing}" stroke-width="2"/>
    <circle cx="30" cy="44" r="12.5" fill="${innerFill}" stroke="${innerRing}" stroke-width="1.5"/>
    <text x="30" y="49" text-anchor="middle" font-size="13" fill="${glyph}">${seriesGlyph(m.series)}</text>
  </svg>`;
}
function renderMedals() {
  const groups = [
    ["章节徽章", m => m.series === "chapter"],
    ["板块纪念牌", m => m.series === "section"],
    ["隐藏牌", m => m.hidden && !["chapter", "section"].includes(m.series)],
  ];

  let html = header();
  html += `<main class="container"><a class="back" href="#/">← 返回首页</a><h1>奖牌墙</h1>`;
  for (const [title, filter] of groups) {
    const list = MEDAL_CATALOG.filter(filter);
    html += `<section class="medal-group"><h2>${title}（${list.length}）</h2><div class="medal-grid">`;
    for (const m of list) {
      const earned = state.user_medals[m.code];
      if (m.hidden && !earned) {
        html += `<div class="medal-card locked"><div class="medal-icon">${medalSvg(m, null)}</div><div class="medal-name">未解锁</div></div>`;
      } else {
        html += `<a class="medal-card ${earned ? "earned" : "unearned"}" href="#/medal/${m.code}">
          <div class="medal-icon">${medalSvg(m, earned)}</div>
          <div class="medal-name">${esc(m.name)}</div>
          <div class="medal-grade">${earned ? (m.series === "chapter" ? starLabel(earned.grade) : gradeLabel(earned.grade)) : "未达成"}</div>
        </a>`;
      }
    }
    html += `</div></section>`;
  }
  html += `</main>`;
  $app().innerHTML = html;
}

function openMedalModal(code) {
  const m = MEDAL_BY_CODE[code];
  if (!m) return;
  const earned = state.user_medals[code];
  const html = `
  <div class="modal-backdrop" onclick="closeModal(event)">
    <div class="modal">
      <button class="modal-close" onclick="closeModal()">×</button>
      <div class="medal-icon big">${medalSvg(m, earned)}</div>
      <h2>${esc(m.name)}</h2>
      <div class="modal-grade">${earned ? (m.series === "chapter" ? starLabel(earned.grade) : gradeLabel(earned.grade)) : "未达成"}</div>
      <p class="modal-desc">${esc(m.desc)}</p>
      <p class="modal-hint">${esc(m.hint)}</p>
      ${earned ? `<p class="modal-earned">获得于 ${new Date(earned.first_achieved_at).toLocaleString("zh-CN")}</p>` : ""}
    </div>
  </div>`;
  $modal().innerHTML = html;
  $modal().style.display = "block";
}
function closeModal(e) {
  if (e && e.target !== e.currentTarget) return;
  $modal().style.display = "none";
  $modal().innerHTML = "";
}

/* =========================================================
   十三、页面：进阶训练（镜像 · 成长链 · 照见）
   ========================================================= */
function renderAdvanced() {
  let html = header();
  html += `<main class="container"><a class="back" href="#/">← 返回首页</a><h1>进阶训练</h1>
    <p class="tagline">镜像题、成长链、照见重训 —— 不计入基础分，但可点亮隐藏奖牌。</p>`;

  // 镜像
  const mirrors = MEDAL_CATALOG.filter(m => m.series === "mirror");
  html += `<section class="adv-group"><h2>镜像题</h2><div class="adv-grid">`;
  for (const m of mirrors) {
    const ids = [m.pair.forward, m.pair.reverse].filter(Boolean);
    html += `<div class="adv-card" style="--c:#7c3aed">
      <span class="adv-icon">${advIcon("mirror")}</span>
      <div class="adv-head">${esc(m.name)}${state.user_medals[m.code] ? " 🏅" : ""}</div>
      <div class="adv-body">${ids.map(id => {
        const fa = state.first_answers[id];
        const mark = fa ? (fa.is_correct ? "✓" : "✗") : "·";
        return `<a class="adv-q" href="#/chapter/x/question/${id}">${esc(id)} ${mark}</a>`;
      }).join("")}</div>
    </div>`;
  }
  html += `</div></section>`;

  // 成长链
  const chains = MEDAL_CATALOG.filter(m => m.series === "growth");
  html += `<section class="adv-group"><h2>成长链</h2><div class="adv-grid">`;
  for (const m of chains) {
    const ids = m.chain.filter(id => findQuestion(id));
    html += `<div class="adv-card" style="--c:#059669">
      <span class="adv-icon">${advIcon("growth")}</span>
      <div class="adv-head">${esc(m.name)}${state.user_medals[m.code] ? " 🏅" : ""}</div>
      <div class="adv-body">${ids.map(id => {
        const fa = state.first_answers[id];
        const mark = fa ? (fa.is_correct ? "✓" : "✗") : "·";
        return `<a class="adv-q" href="#/chapter/x/question/${id}">${esc(id)} ${mark}</a>`;
      }).join("") || '<span class="muted">（四关题目待填）</span>'}</div>
    </div>`;
  }
  html += `</div></section>`;

  // 照见
  const see = MEDAL_BY_CODE["SEE"];
  const seeIds = see.group.filter(id => findQuestion(id));
  html += `<section class="adv-group"><h2>照见重训</h2><div class="adv-grid">
    <div class="adv-card" style="--c:#d97706">
      <span class="adv-icon">${advIcon("see")}</span>
      <div class="adv-head">${esc(see.name)}${state.user_medals[see.code] ? " 🏅" : ""}</div>
      <div class="adv-body">${seeIds.map(id => {
        const fa = state.first_answers[id];
        const mark = fa ? (fa.is_correct ? "✓" : "✗") : "·";
        return `<a class="adv-q" href="#/chapter/x/question/${id}">${esc(id)} ${mark}</a>`;
      }).join("") || '<span class="muted">（照见题待填）</span>'}</div>
    </div>
  </div></section>`;

  html += `</main>`;
  $app().innerHTML = html;
}

/* =========================================================
   十四、页面：后台（导出/导入、铸造记录、异常）
   ========================================================= */
function renderAdmin() {
  let html = header();
  html += `<main class="container"><a class="back" href="#/">← 返回首页</a><h1>后台</h1>`;

  html += `<section class="admin-group"><h2>数据备份</h2>
    <p class="hint">导出：把当前进度存成一个 JSON 文件；导入：把之前导出的文件恢复回来（跨设备/防清缓存）。</p>
    <div class="meta-actions">
      <button class="btn" onclick="exportData()">导出进度</button>
      <button class="btn ghost" onclick="importData()">导入进度</button>
      <button class="btn danger" onclick="resetData()">清空全部进度</button>
    </div></section>`;

  // 铸造记录
  const earned = Object.entries(state.user_medals).sort((a, b) => b[1].first_achieved_at - a[1].first_achieved_at);
  html += `<section class="admin-group"><h2>铸造记录（${earned.length}）</h2><div class="admin-list">`;
  if (!earned.length) html += `<div class="muted">暂无。</div>`;
  for (const [code, m] of earned) {
    const medal = MEDAL_BY_CODE[code];
    html += `<div class="admin-row">
      <span class="medal-icon">${medalSvg(medal, m)}</span>
      <span class="admin-name">${esc(medal ? medal.name : code)}</span>
      <span class="admin-grade">${medal && medal.series === "chapter" ? starLabel(m.grade) : gradeLabel(m.grade)}</span>
      <span class="admin-time">${new Date(m.first_achieved_at).toLocaleString("zh-CN")}</span>
    </div>`;
  }
  html += `</div></section>`;

  // 异常记录
  html += `<section class="admin-group"><h2>异常记录（${state.anomaly_log.length}）</h2><div class="admin-list">`;
  if (!state.anomaly_log.length) html += `<div class="muted">暂无。</div>`;
  for (const a of state.anomaly_log) {
    html += `<div class="admin-row">
      <span>${esc(a.questionId)}</span>
      <span class="admin-grade">${esc(a.reason)}</span>
      <span class="admin-time">${new Date(a.detected_at).toLocaleString("zh-CN")}</span>
      <span>${a.resolved ? "已解除" : "未解除"}</span>
    </div>`;
  }
  html += `</div></section>`;

  html += `</main>`;
  $app().innerHTML = html;
}

/* =========================================================
   十五、导出 / 导入 / 清空
   ========================================================= */
function exportData() {
  const payload = { app: "思维训练", version: 1, exported_at: Date.now(), data: state };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "思维训练-进度-" + new Date().toISOString().slice(0, 10) + ".json";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function importData() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "application/json,.json";
  input.onchange = () => {
    const file = input.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        const data = parsed.data || parsed;
        if (!data.first_answers && !data.user_medals) throw new Error("格式不对");
        state = Object.assign(defaultState(), data);
        saveState();
        alert("导入成功");
        route();
      } catch (e) {
        alert("导入失败：文件格式不正确");
      }
    };
    reader.readAsText(file);
  };
  input.click();
}

function resetData() {
  const html = `
  <div class="modal-backdrop" onclick="closeModal(event)">
    <div class="modal">
      <button class="modal-close" onclick="closeModal()">×</button>
      <h2>清空全部进度</h2>
      <p class="modal-desc">此操作不可撤销，将删除所有答题记录、分数与奖牌。</p>
      <p class="modal-hint">如需继续，请在下方输入「确认清空」四个字：</p>
      <input id="reset-confirm-input" class="reset-input" type="text" placeholder="确认清空" autocomplete="off" />
      <div style="margin-top:16px;display:flex;gap:10px;justify-content:center;">
        <button class="btn ghost" onclick="closeModal()">取消</button>
        <button class="btn danger" onclick="doReset()">确认清空</button>
      </div>
    </div>
  </div>`;
  $modal().innerHTML = html;
  $modal().style.display = "block";
  const input = document.getElementById("reset-confirm-input");
  if (input) input.focus();
}

function doReset() {
  const input = document.getElementById("reset-confirm-input");
  const val = input ? input.value.trim() : "";
  if (val !== "确认清空") {
    if (input) { input.value = ""; input.focus(); }
    alert("输入内容不正确，请输入「确认清空」四个字。");
    return;
  }
  state = defaultState();
  saveState();
  closeModal();
  route();
}

/* =========================================================
   启动
   ========================================================= */
route();
