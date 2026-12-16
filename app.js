// app.js — 保密知识刷题核心逻辑（Vue 3 Composition API，全局构建）
const { createApp, ref, computed, watch, onMounted, onUnmounted } = Vue;

const STORAGE = { progress: "progress", wrong: "wrong", stats: "stats" };
const TYPE_LABELS = { fill: "填空题", judge: "判断题", single: "单选题", multi: "多选题", essay: "简答题" };
const INTERVAL_LADDER = [1, 3, 7, 14, 30]; // 天
const DAY_MS = 86400000;
const EXAM_PLAN = { fill: 15, judge: 15, single: 15, multi: 15, essay: 3 }; // 共 63 题，按类型分组顺序出题
const TOTAL_QUESTIONS = (typeof QUESTIONS !== "undefined" ? QUESTIONS.length : 123);

function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (e) { return fallback; }
}
function saveJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* 存储不可用时静默降级 */ }
}
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const app = createApp({
  setup() {
    // ---------- 响应式状态 ----------
    const mode = ref("home"); // home | practice | exam | wrong | review
    const typeTab = ref("fill");
    const queue = ref([]);
    const idx = ref(0);
    const answered = ref(false);
    const result = ref(null);
    const examTime = ref(0);
    const examAnswers = ref({});
    const wrongList = ref([]);
    const dueList = ref([]);
    const stats = ref({ total: TOTAL_QUESTIONS, correct: 0, done: 0 });
    const progress = ref({}); // { [id]: { interval, due, streak } }
    const fillSlots = ref([]);
    const selected = ref([]);
    const essayText = ref("");
    const essayShown = ref(false);
    const practiceDoneIds = ref(new Set()); // 本次练习已计分题，防重复计分
    let examTimer = null;

    // 填空空位数（字符串答案按 1 空计）
    function slotCountOf(q) {
      return q && q.type === "fill" ? (Array.isArray(q.answer) ? q.answer.length : 1) : 0;
    }
    // idx 变化时把填空/选择状态同步到当前题：
    // 考试模式从 examAnswers 恢复该题作答（填空数组 / 选择索引 / 判断布尔）；
    // 练习模式每题独立、初始为空
    function syncFillSlots() {
      const q = currentQ.value;
      const n = slotCountOf(q);
      const next = new Array(n).fill(null);
      if (mode.value === "exam" && q) {
        const saved = examAnswers.value[q.id];
        if (Array.isArray(saved)) saved.forEach((w, i) => { if (i < n && w != null) next[i] = w; });
        if (q.type === "judge") selected.value = saved == null ? [] : [saved === true ? 0 : 1];
        else if (q.type === "single") selected.value = saved != null ? [saved] : [];
        else if (q.type === "multi") selected.value = Array.isArray(saved) ? saved.slice() : [];
        else selected.value = [];
        // 简答题：恢复已写内容（未作答则为空）
        essayText.value = q.type === "essay" && typeof saved === "string" ? saved : "";
      } else {
        selected.value = [];
      }
      fillSlots.value = next;
    }
    watch(idx, syncFillSlots);

    // ---------- 初始化：从 localStorage 恢复 ----------
    wrongList.value = loadJSON(STORAGE.wrong, []);
    stats.value = Object.assign(
      { total: TOTAL_QUESTIONS, correct: 0, done: 0, byType: {} },
      loadJSON(STORAGE.stats, {})
    );
    if (!stats.value.byType) stats.value.byType = {};
    progress.value = loadJSON(STORAGE.progress, {});
    refreshDueList();

    function refreshDueList() {
      const now = Date.now();
      dueList.value = Object.keys(progress.value)
        .filter((id) => {
          const p = progress.value[id];
          return p && typeof p.due === "number" && p.due <= now;
        })
        .map(Number)
        .sort((a, b) => progress.value[a].due - progress.value[b].due);
    }

    // ---------- 题型与考试相关 computed ----------
    const currentQ = computed(() => queue.value[idx.value] || null);
    // 进度：已练题数 / 总题数（各题型 done 之和）
    const progressPct = computed(() => {
      const done = Object.values(stats.value.byType || {}).reduce((s, t) => s + (t.done || 0), 0);
      return TOTAL_QUESTIONS ? Math.round((done / TOTAL_QUESTIONS) * 100) : 0;
    });
    // 本轮队列进度（当前题号 / 队列长度），用于错题重练 / 记忆复习
    const queuePct = computed(() =>
      queue.value.length ? Math.round(((idx.value + 1) / queue.value.length) * 100) : 0
    );
    // 是否处于「本次完成」态
    const isFinished = computed(() => !!(result.value && result.value.finished));
    const typeCounts = computed(() => {
      const c = { fill: 0, judge: 0, single: 0, multi: 0, essay: 0 };
      QUESTIONS.forEach((q) => { c[q.type] = (c[q.type] || 0) + 1; });
      return c;
    });
    const examTotal = computed(() => queue.value.length);
    const examAnsweredCount = computed(() =>
      Object.keys(examAnswers.value).filter((k) => examAnswers.value[k] != null).length
    );
    const examProgressPct = computed(() =>
      examTotal.value ? Math.round((examAnsweredCount.value / examTotal.value) * 100) : 0
    );
    const examResult = computed(() => {
      if (mode.value !== "exam" || !queue.value.length) return null;
      let correct = 0;
      const wrongs = [];
      // 客观题自动判分（未作答视为错误）
      const objective = queue.value.filter((q) => q.type !== "essay");
      objective.forEach((q) => {
        const user = examAnswers.value[q.id];
        if (user == null) { wrongs.push(q); return; }
        if (isCorrect(q, user)) correct++; else wrongs.push(q);
      });
      // 简答题不自动判分，仅收集作答与参考答案供自评
      const essays = queue.value
        .filter((q) => q.type === "essay")
        .map((q) => ({
          id: q.id,
          q: q.q,
          user: typeof examAnswers.value[q.id] === "string" ? examAnswers.value[q.id] : "",
          reference: q.answer,
        }));
      return {
        score: objective.length ? Math.round((correct / objective.length) * 100) : 0,
        correct,
        total: objective.length,
        wrongs,
        essays,
      };
    });
    const examTimeText = computed(() => {
      const t = examTime.value;
      const m = String(Math.floor(t / 60)).padStart(2, "0");
      const s = String(t % 60).padStart(2, "0");
      return `${m}:${s}`;
    });
    const usedWords = computed(() => {
      const q = currentQ.value;
      if (!q || q.type !== "fill") return [];
      const used = [];
      const pool = q.pool || [];
      fillSlots.value.forEach((w) => {
        if (w != null && pool.includes(w) && !used.includes(w)) used.push(w);
      });
      return used;
    });
    const typeLabel = (type) => TYPE_LABELS[type] || type;

    // ---------- 工具：拆题干 / 判分 ----------
    function stemOf(id) {
      const q = QUESTIONS.find((x) => x.id === id);
      return q ? q.q : "";
    }
    function typeOf(id) {
      const q = QUESTIONS.find((x) => x.id === id);
      return q ? q.type : "";
    }
    // 分段结构（静态，不依赖填空作答状态）
    function qSegs(q) {
      if (!q || q.type !== "fill") return [{ text: q ? q.q : "" }];
      const parts = [];
      const segs = String(q.q).split("____");
      segs.forEach((text, i) => {
        if (text) parts.push({ text });
        if (i < segs.length - 1) parts.push({ slot: true, index: i });
      });
      return parts;
    }
    function isCorrect(q, user) {
      switch (q.type) {
        case "fill": {
          const ans = Array.isArray(q.answer) ? q.answer : [q.answer];
          if (!Array.isArray(user)) return false;
          return ans.length === user.length &&
            ans.every((a, i) => String(a).trim() === String(user[i] != null ? user[i] : "").trim());
        }
        case "judge": return !!user === !!q.answer;
        case "single": return user === q.answer;
        case "multi": {
          if (!Array.isArray(user)) return false;
          const a = q.answer.slice().sort((x, y) => x - y);
          const u = user.slice().sort((x, y) => x - y);
          return a.length === u.length && a.every((v, i) => v === u[i]);
        }
        default: return null; // essay 不判分
      }
    }

    // ---------- 记忆调度 ----------
    // remembered=true: 间隔按 streak 升级 1→3→7→14→30（streak 递增后再取档）
    // remembered=false: 重置为 1 天、立即到期
    function scheduleQuestion(id, remembered) {
      const now = Date.now();
      const prev = progress.value[id];
      const streak = remembered ? (prev ? prev.streak + 1 : 1) : 0;
      const interval = remembered ? INTERVAL_LADDER[Math.min(streak - 1, INTERVAL_LADDER.length - 1)] : 1;
      const p = {
        interval,
        streak,
        due: remembered ? now + interval * DAY_MS : now,
      };
      progress.value[id] = p;
      refreshDueList();
      saveJSON(STORAGE.progress, progress.value);
    }

    // ---------- 统计 ----------
    function bumpStats(type, ok) {
      const nowDone = new Set(practiceDoneIds.value);
      const sid = currentQ.value ? currentQ.value.id : null;
      if (sid == null || nowDone.has(sid)) return; // 同一题本次练习只计一次
      nowDone.add(sid);
      practiceDoneIds.value = nowDone;
      const bt = stats.value.byType[type] || { done: 0, correct: 0 };
      bt.done += 1;
      if (ok) bt.correct += 1;
      stats.value.byType[type] = bt;
      stats.value.done += 1;
      if (ok) stats.value.correct += 1;
      saveJSON(STORAGE.stats, stats.value);
    }

    // ---------- 错题本 ----------
    function addWrong(id) {
      if (!wrongList.value.includes(id)) {
        wrongList.value = wrongList.value.concat(id);
        saveJSON(STORAGE.wrong, wrongList.value);
      }
    }
    function removeWrong(id) {
      const next = wrongList.value.filter((x) => x !== id);
      if (next.length !== wrongList.value.length) {
        wrongList.value = next;
        saveJSON(STORAGE.wrong, wrongList.value);
      }
    }

    // ---------- 填空 / 选择交互 ----------
    // 模板传的是题目对象（selectFill(word, q)），自动填入第一个空
    function selectFill(word, q) {
      if (!q || q.type !== "fill") return;
      const n = Array.isArray(q.answer) ? q.answer.length : 1;
      let target = -1;
      for (let i = 0; i < n; i++) { if (fillSlots.value[i] == null) { target = i; break; } }
      if (target < 0) return; // 已全部填满，需先点击空位撤回
      fillSlots.value = fillSlots.value.slice();
      fillSlots.value[target] = word;
      if (mode.value === "exam") examAnswers.value = Object.assign({}, examAnswers.value, { [q.id]: fillSlots.value.slice() });
    }
    // 模板传的是分段下标（removeFill(s, q)），经 slotIndexOf 映射到空序号
    function removeFill(slotIndex) {
      if (slotIndex == null || slotIndex < 0) return;
      fillSlots.value = fillSlots.value.slice();
      fillSlots.value[slotIndex] = null;
      const cur = currentQ.value;
      if (cur && mode.value === "exam") {
        examAnswers.value = Object.assign({}, examAnswers.value, { [cur.id]: fillSlots.value.slice() });
      }
    }
    function toggleOption(i) {
      const q = currentQ.value;
      if (!q || q.type === "fill") return;
      if (q.type === "single" || q.type === "judge") {
        selected.value = [i];
      } else {
        const at = selected.value.indexOf(i);
        selected.value = at >= 0
          ? selected.value.filter((x) => x !== i)
          : selected.value.concat(i);
      }
      if (mode.value === "exam") syncExamAnswer(q);
    }
    function syncExamAnswer(q) {
      if (!q) return;
      if (q.type === "judge") examAnswers.value = Object.assign({}, examAnswers.value, { [q.id]: selected.value[0] === 0 });
      else if (q.type === "single") examAnswers.value = Object.assign({}, examAnswers.value, { [q.id]: selected.value[0] });
      else if (q.type === "multi") examAnswers.value = Object.assign({}, examAnswers.value, { [q.id]: selected.value.slice() });
    }
    // 简答题输入：同步到共享文本，考试模式下按题持久化到 examAnswers
    function onEssayInput(e) {
      essayText.value = e && e.target ? e.target.value : "";
      const q = currentQ.value;
      if (q && q.type === "essay" && mode.value === "exam") {
        examAnswers.value = Object.assign({}, examAnswers.value, { [q.id]: essayText.value });
      }
    }
    function correctOptionIndices(q) {
      if (q.type === "judge") return [q.answer ? 0 : 1];
      if (q.type === "single") return [q.answer];
      return q.answer || [];
    }
    function optionClass(q, i) {
      if (!answered.value) {
        return selected.value.includes(i) ? "option-selected" : "";
      }
      const qSel = correctOptionIndices(q);
      const cls = [];
      if (qSel.includes(i)) cls.push("option-correct");
      if (selected.value.includes(i) && !qSel.includes(i)) cls.push("option-wrong");
      return cls.join(" ");
    }
    // 考试页：仅高亮已选项，作答过程中绝不暴露正确答案（交卷后由结果页统一展示）
    function examOptionClass(q, i) {
      return selected.value.includes(i) ? "option-selected" : "";
    }
    function isExamAnswered(id) {
      const v = examAnswers.value[id];
      return v != null && v !== "";
    }

    // ---------- 模式切换 ----------
    function resetQuestionState() {
      idx.value = 0;
      answered.value = false;
      result.value = null;
      fillSlots.value = [];
      selected.value = [];
      essayText.value = "";
      essayShown.value = false;
      practiceDoneIds.value = [];
    }
    function goHome() {
      stopExamTimer();
      mode.value = "home";
      refreshDueList();
      resetQuestionState();
      examAnswers.value = {};
      result.value = null;
    }
    function startPractice(tab) {
      typeTab.value = tab;
      queue.value = QUESTIONS.filter((q) => q.type === tab);
      resetQuestionState();
      mode.value = "practice";
      syncFillSlots();
    }
    // 打开错题本列表页
    function openWrongBook() {
      resetQuestionState();
      mode.value = "wrong";
    }
    function startWrongReview(id) {
      if (id != null) {
        // 单题重练
        const q = QUESTIONS.find((x) => x.id === id);
        queue.value = q ? [q] : [];
      } else {
        queue.value = wrongList.value
          .map((iid) => QUESTIONS.find((q) => q.id === iid))
          .filter(Boolean);
      }
      resetQuestionState();
      mode.value = "wrongPractice";
      syncFillSlots();
    }
    function startReview() {
      queue.value = dueList.value
        .map((id) => QUESTIONS.find((q) => q.id === id))
        .filter(Boolean);
      resetQuestionState();
      mode.value = "review";
      syncFillSlots();
    }
    function startExam() {
      const picked = [];
      Object.keys(EXAM_PLAN).forEach((type) => {
        const pool = QUESTIONS.filter((q) => q.type === type);
        picked.push(...shuffle(pool).slice(0, EXAM_PLAN[type]));
      });
      // 保持类型分组顺序：填空→判断→单选→多选→简答（组内随机）
      queue.value = picked;
      examAnswers.value = {};
      examTime.value = 0;
      resetQuestionState();
      mode.value = "exam";
      startExamTimer();
      syncFillSlots(); // 首题立即初始化填空/选择状态（watch 只在 idx 变化时触发）
    }
    function startExamTimer() {
      stopExamTimer();
      examTimer = setInterval(() => { examTime.value += 1; }, 1000);
    }
    function stopExamTimer() {
      if (examTimer) { clearInterval(examTimer); examTimer = null; }
    }
    function finishExam() {
      stopExamTimer();
      // 考试模式不计 stats，但错题进 wrongList
      const er = examResult.value;
      const wrongListPayload = er.wrongs.map((q) => {
        addWrong(q.id);
        return {
          id: q.id,
          q: q.q,
          correctText: correctTextOf(q),
        };
      });
      result.value = {
        score: er.score,
        correctCount: er.correct,
        objectiveTotal: er.total,
        wrongList: wrongListPayload,
        essays: er.essays,
      };
      answered.value = false;
    }
    // 正确答案文本（填空逐空；选择取选项原文；判断为 正确/错误）
    function correctTextOf(q) {
      if (q.type === "fill") {
        return Array.isArray(q.answer)
          ? q.answer.map((a, i) => `第${i + 1}空：${a}`).join("；")
          : q.answer;
      }
      if (q.type === "judge") return q.answer ? "正确" : "错误";
      if (q.type === "single") return q.options[q.answer];
      if (q.type === "multi") return (q.answer || []).map((i) => q.options[i]).join("、");
      return q.answer;
    }

    // ---------- 提交判分 ----------
    function submitAnswer() {
      const q = currentQ.value;
      if (!q || answered.value) return;
      let user, ok = null;

      if (q.type === "fill") {
        user = fillSlots.value.slice();
        const ans = Array.isArray(q.answer) ? q.answer : [q.answer];
        while (user.length < ans.length) user.push(null);
        ok = isCorrect(q, user);
      } else if (q.type === "judge") {
        user = selected.value[0] === 0; // 选项 0 = 正确
        ok = isCorrect(q, user);
      } else if (q.type === "single") {
        user = selected.value[0];
        ok = isCorrect(q, user);
      } else if (q.type === "multi") {
        user = selected.value.slice();
        ok = isCorrect(q, user);
      } else if (q.type === "essay") {
        essayShown.value = true;
        // essay 不判分：ok=true 表示"已提交并展开参考答案"
        result.value = { ok: true, correctText: q.answer, selfRate: undefined, essay: true };
        answered.value = true;
        // 简答同样进入记忆调度：默认"没记住"，由用户点击自评按钮升级
        scheduleQuestion(q.id, false);
        if (mode.value !== "exam") bumpStats(q.type, null);
        return;
      }

      answered.value = true;
      result.value = { ok, correctText: correctTextOf(q) };

      // 客观题：错题入库 / 答对移除
      if (ok) {
        removeWrong(q.id);
      } else {
        addWrong(q.id);
        scheduleQuestion(q.id, false); // 答错立即到期
      }
      // 统计（考试模式不计）
      if (mode.value !== "exam") bumpStats(q.type, ok);
    }

    function selfRate(remembered) {
      const q = currentQ.value;
      if (!q) return;
      if (result.value) result.value.selfRate = remembered;
      scheduleQuestion(q.id, remembered);
      // 自评后退出该题
      nextQ();
    }

    function nextQ() {
      if (idx.value < queue.value.length - 1) {
        idx.value += 1;
        answered.value = false;
        result.value = null;
        essayShown.value = false;
        essayText.value = "";
        selected.value = [];
      } else if (mode.value === "practice" || mode.value === "wrong" || mode.value === "wrongPractice" || mode.value === "review") {
        result.value = { finished: true };
      }
    }
    function prevQ() {
      if (idx.value > 0) {
        idx.value -= 1;
        answered.value = false;
        result.value = null;
        essayShown.value = false;
        essayText.value = "";
        selected.value = [];
      }
    }

    // ---------- 键盘快捷操作（PC 端） ----------
    // ← / → 切换题目；Enter 未提交时提交、已提交时进入下一题
    const KEY_NAV_MODES = new Set(["practice", "wrongPractice", "review"]);
    function isTextEntry(el) {
      if (!el) return false;
      return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable === true;
    }
    function isInteractive(el) {
      return !!(el && el.closest && el.closest("button, a, input, textarea, select, [contenteditable='true']"));
    }
    function onKeydown(e) {
      if (!KEY_NAV_MODES.has(mode.value)) return;
      if (isTextEntry(e.target)) return; // 不抢输入框的方向键 / 回车
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        prevQ();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        nextQ();
      } else if (e.key === "Enter") {
        // 焦点在按钮等可交互元素上时交给原生行为，避免重复触发
        if (isInteractive(e.target)) return;
        e.preventDefault();
        if (!answered.value) submitAnswer();
        else nextQ();
      }
    }
    onMounted(() => window.addEventListener("keydown", onKeydown));
    onUnmounted(() => window.removeEventListener("keydown", onKeydown));
    function goTypeTab(tab) { startPractice(tab); }
    function examAnswer(q, value) { examAnswers.value[q.id] = value; }
    function examFillAnswer(q) {
      examAnswers.value[q.id] = fillSlots.value.slice();
    }
    function examJudgeAnswer(sel) {
      examAnswers.value[currentQ.value.id] = sel === 0;
    }
    function examSingleAnswer(i) {
      examAnswers.value[currentQ.value.id] = i;
    }
    function examMultiAnswer(i) {
      const q = currentQ.value;
      const cur = examAnswers.value[q.id];
      const arr = Array.isArray(cur) ? cur.slice() : [];
      const at = arr.indexOf(i);
      if (at >= 0) arr.splice(at, 1); else arr.push(i);
      examAnswers.value[q.id] = arr;
    }

    // ---------- 持久化 ----------
    watch(progress, (v) => saveJSON(STORAGE.progress, v), { deep: true });
    watch(wrongList, (v) => saveJSON(STORAGE.wrong, v), { deep: true });
    watch(stats, (v) => saveJSON(STORAGE.stats, v), { deep: true });

    return {
      // 状态
      mode, typeTab, queue, idx, answered, result, examTime, examAnswers,
      wrongList, dueList, stats, fillSlots, selected, essayText, essayShown,
      // computed
      currentQ, progressPct, queuePct, isFinished, typeCounts, examTotal, examAnsweredCount, examProgressPct,
      examResult, examTimeText, usedWords, typeLabel,
      // 方法
      goHome, startPractice, startExam, openWrongBook, startWrongReview, startReview,
      qSegs, selectFill, removeFill, toggleOption, optionClass,
      examOptionClass,
      submitAnswer, selfRate, nextQ, prevQ, goTypeTab, scheduleQuestion, onEssayInput,
      isExamAnswered, stemOf, typeOf, finishExam,
    };
  },
});

    // ---------- 子组件：填空空位（隔离渲染，避免多卡 v-show 干扰） ----------
    const FillSlot = {
      name: "FillSlot",
      props: { slotIndex: Number, slots: Array },
      emits: ["remove"],
      template: '<span class="fill-slot" :class="{ \'fill-slot-filled\': filled }" @click="filled && $emit(\'remove\', slotIndex)">{{ word || "" }}</span>',
      computed: {
        filled() { return this.slots && this.slots[this.slotIndex] != null; },
        word() { return this.slots ? this.slots[this.slotIndex] : null; },
      },
    };
    app.component("fill-slot", FillSlot);
app.mount("#app");
