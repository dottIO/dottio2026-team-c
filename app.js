/**
 * AIエージェント完全マスター講座 - メインアプリケーションロジック
 * 要件対応：
 * - FR-01〜04: Udemy「コースの内容」4セクション構成＋ブラウザ上部再生＋はじめにガイド
 * - FR-05〜06: 進捗バー・残り時間・60分学習タイマー＋localStorage自動保存
 * - FR-07: Googleドライブ /preview 埋め込み＋再読み込み＋ /view 別タブ直リンク
 * - FR-08〜09: 中項目別（第1〜3部）実践理解度クイズ＋即時解説＋間違えた問題のみ再挑戦
 */

(function () {
  "use strict";

  const COURSE_STATE_KEY = "dott_ai_agent_course_state_v1";
  const INITIAL_TIMER_SEC = 60 * 60; // 60分

  // 全アイテム（動画01〜20＋クイズQ1〜Q3）の順序リストを構築
  const SEQUENCE_ITEMS = [];
  COURSE_SECTIONS.forEach((sec) => {
    sec.videos.forEach((v) => {
      SEQUENCE_ITEMS.push({
        type: "video",
        id: v.id,
        sectionId: sec.id,
        partLabel: sec.partLabel,
        sectionTitle: sec.title,
        video: v
      });
    });
    if (sec.quiz) {
      SEQUENCE_ITEMS.push({
        type: "quiz",
        id: sec.quiz.id,
        sectionId: sec.id,
        partLabel: sec.partLabel,
        sectionTitle: sec.title,
        quiz: sec.quiz
      });
    }
  });

  // アプリケーション状態
  let state = {
    activeItemId: "01",
    completedVideos: {}, // { "01": true, ... }
    quizAnswers: {}, // { "Q1": { "q1-1": "B", ... }, ... }
    quizFilterWrongOnly: {}, // { "Q1": false, ... }
    openSections: { sec0: true, sec1: true, sec2: true, sec3: true },
    timerRemainingSec: INITIAL_TIMER_SEC,
    timerRunning: false
  };

  let timerIntervalId = null;

  // レトロシューティングクイズ状態
  const shooterState = {
    isOpen: false,
    pool: [],
    queue: [],
    current: null,
    streak: 0,
    bestStreak: 0,
    totalKills: 0,
    round: 0,
    locked: false,
    commTimerId: null
  };

  // --------------------------------------------------------------------------
  // localStorage 読み書き
  // --------------------------------------------------------------------------
  function loadState() {
    try {
      const raw = localStorage.getItem(COURSE_STATE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved && typeof saved === "object") {
        if (saved.activeItemId) state.activeItemId = saved.activeItemId;
        if (saved.completedVideos) state.completedVideos = saved.completedVideos;
        if (saved.quizAnswers) state.quizAnswers = saved.quizAnswers;
        if (saved.openSections) state.openSections = { ...state.openSections, ...saved.openSections };
        if (typeof saved.timerRemainingSec === "number") {
          state.timerRemainingSec = Math.max(0, Math.min(INITIAL_TIMER_SEC, saved.timerRemainingSec));
        }
      }
    } catch (e) {
      console.warn("状態の読み込みをスキップしました:", e);
    }
  }

  function saveState() {
    try {
      localStorage.setItem(
        COURSE_STATE_KEY,
        JSON.stringify({
          activeItemId: state.activeItemId,
          completedVideos: state.completedVideos,
          quizAnswers: state.quizAnswers,
          openSections: state.openSections,
          timerRemainingSec: state.timerRemainingSec
        })
      );
    } catch (e) {
      console.warn("状態の保存をスキップしました:", e);
    }
  }

  // --------------------------------------------------------------------------
  // GoogleドライブURL / ファイルID 変換ヘルパー
  // --------------------------------------------------------------------------
  function resolveDriveUrls(rawConfigValue) {
    const trimmed = (rawConfigValue || "").trim();
    if (!trimmed) {
      return { hasUrl: false, previewUrl: "", viewUrl: "", isMp4: false };
    }

    // 直接MP4パスやURLが指定された場合
    if (/\.mp4(\?.*)?$/i.test(trimmed)) {
      return { hasUrl: true, previewUrl: trimmed, viewUrl: trimmed, isMp4: true };
    }

    // Googleドライブ URL からファイルIDを抽出
    let fileId = "";
    const matchFileD = trimmed.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
    const matchIdParam = trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/);

    if (matchFileD && matchFileD[1]) {
      fileId = matchFileD[1];
    } else if (matchIdParam && matchIdParam[1]) {
      fileId = matchIdParam[1];
    } else if (/^[a-zA-Z0-9_-]{15,}$/.test(trimmed)) {
      // ファイルID単体が設定された場合
      fileId = trimmed;
    }

    if (fileId) {
      return {
        hasUrl: true,
        previewUrl: `https://drive.google.com/file/d/${fileId}/preview`,
        viewUrl: `https://drive.google.com/file/d/${fileId}/view`,
        isMp4: false
      };
    }

    // その他の外部埋め込みURL
    return {
      hasUrl: true,
      previewUrl: trimmed,
      viewUrl: trimmed,
      isMp4: false
    };
  }

  // --------------------------------------------------------------------------
  // クイズ完了判定ヘルパー
  // --------------------------------------------------------------------------
  function isQuizCompleted(quiz) {
    const answers = state.quizAnswers[quiz.id] || {};
    return quiz.questions.every((q) => Boolean(answers[q.id]));
  }

  function getQuizScore(quiz) {
    const answers = state.quizAnswers[quiz.id] || {};
    let answered = 0;
    let correct = 0;
    quiz.questions.forEach((q) => {
      if (answers[q.id]) {
        answered += 1;
        if (answers[q.id] === q.correct) {
          correct += 1;
        }
      }
    });
    return { answered, correct, total: quiz.questions.length };
  }

  function getQuizById(quizId) {
    for (const sec of COURSE_SECTIONS) {
      if (sec.quiz && sec.quiz.id === quizId) {
        return sec.quiz;
      }
    }
    return null;
  }

  function shuffleArray(arr) {
    const cloned = [...arr];
    for (let i = cloned.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [cloned[i], cloned[j]] = [cloned[j], cloned[i]];
    }
    return cloned;
  }

  function buildShooterQuestionPool() {
    const questions = [];
    COURSE_SECTIONS.forEach((sec) => {
      if (!sec.quiz || !Array.isArray(sec.quiz.questions)) return;
      sec.quiz.questions.forEach((q) => {
        questions.push({
          sectionId: sec.id,
          sectionLabel: sec.partLabel,
          sectionTitle: sec.title,
          quizId: sec.quiz.id,
          quizTitle: sec.quiz.title,
          question: q
        });
      });
    });
    return questions;
  }

  function ensureShooterQueue() {
    if (shooterState.queue.length > 0) return;
    shooterState.queue = shuffleArray(shooterState.pool);
  }

  function getCurrentShooterElements() {
    return {
      modal: document.getElementById("shooter-game-modal"),
      modalInner: document.querySelector("#shooter-game-modal .shooter-modal-inner"),
      sourceEl: document.getElementById("shooter-source"),
      questionEl: document.getElementById("shooter-question-text"),
      enemyListEl: document.getElementById("shooter-enemy-list"),
      logEl: document.getElementById("shooter-battle-log"),
      nextBtn: document.getElementById("btn-shooter-next"),
      streakEl: document.getElementById("shooter-streak"),
      bestStreakEl: document.getElementById("shooter-best-streak"),
      totalKillsEl: document.getElementById("shooter-total-kills"),
      roundEl: document.getElementById("shooter-round")
    };
  }

  function renderShooterHud() {
    const { streakEl, bestStreakEl, totalKillsEl, roundEl } = getCurrentShooterElements();
    if (streakEl) streakEl.textContent = String(shooterState.streak);
    if (bestStreakEl) bestStreakEl.textContent = String(shooterState.bestStreak);
    if (totalKillsEl) totalKillsEl.textContent = String(shooterState.totalKills);
    if (roundEl) roundEl.textContent = String(shooterState.round);
  }

  function showShooterComm(speaker, icon, text, durationMs) {
    const commWindow = document.getElementById("shooter-comm-window");
    const commSpeaker = document.getElementById("shooter-comm-speaker");
    const commIcon = document.getElementById("shooter-comm-icon");
    const commText = document.getElementById("shooter-comm-text");
    if (!commWindow || !commSpeaker || !commIcon || !commText) return;

    commSpeaker.textContent = speaker;
    commIcon.textContent = icon;
    commText.textContent = text;
    commWindow.classList.add("is-active");

    if (shooterState.commTimerId) {
      clearTimeout(shooterState.commTimerId);
    }

    shooterState.commTimerId = setTimeout(() => {
      commWindow.classList.remove("is-active");
      shooterState.commTimerId = null;
    }, durationMs || 2800);
  }

  function setShooterLog(message, type) {
    const { logEl } = getCurrentShooterElements();
    if (!logEl) return;
    logEl.textContent = message;
    logEl.classList.remove("is-success", "is-fail");
    if (type === "success") logEl.classList.add("is-success");
    if (type === "fail") logEl.classList.add("is-fail");
  }

  function renderShooterQuestion() {
    ensureShooterQueue();
    shooterState.current = shooterState.queue.shift() || null;
    shooterState.locked = false;
    shooterState.round += 1;

    const {
      modalInner,
      sourceEl,
      questionEl,
      enemyListEl,
      nextBtn
    } = getCurrentShooterElements();

    if (!shooterState.current || !enemyListEl || !questionEl) {
      setShooterLog("出題できる問題が見つかりませんでした。", "fail");
      return;
    }

    if (modalInner) {
      modalInner.classList.remove("is-counterattack");
    }

    const { sectionLabel, sectionTitle, quizTitle, question } = shooterState.current;
    if (sourceEl) {
      sourceEl.textContent = `MISSION SOURCE: ${sectionLabel} ${sectionTitle} / ${quizTitle}`;
    }
    questionEl.textContent = question.question;

    enemyListEl.innerHTML = question.choices
      .map((choice) => {
        return `
          <button type="button" class="enemy-choice-btn" data-shooter-choice="${escapeHtml(choice.label)}">
            <span class="enemy-label">${escapeHtml(choice.label)}</span>
            <span class="enemy-ship-row">
              <span class="plane plane--enemy" aria-hidden="true">
                <span class="plane-body"></span>
                <span class="plane-wing wing-left"></span>
                <span class="plane-wing wing-right"></span>
                <span class="plane-tail"></span>
                <span class="plane-nose"></span>
              </span>
              <span class="enemy-ship">敵機 ${escapeHtml(choice.label)}</span>
            </span>
            <span class="enemy-text">${escapeHtml(choice.text)}</span>
          </button>
        `;
      })
      .join("");

    if (nextBtn) {
      nextBtn.disabled = true;
      nextBtn.textContent = "次の敵編隊へ";
    }

    setShooterLog("交戦開始。正しい敵機をロックオンして発砲してください。", null);
    renderShooterHud();

    if (shooterState.round === 1) {
      showShooterComm("作戦管制 ペッピー", "🐰", "敵編隊を確認。正解の敵機だけを狙って！", 3200);
    } else if (shooterState.round % 4 === 0) {
      showShooterComm("僚機 ファルコ", "🦅", "いい感じだ。落ち着いて次も当てようぜ！", 2600);
    }
  }

  function openShooterGameModal() {
    const { modal } = getCurrentShooterElements();
    if (!modal) return;

    shooterState.pool = buildShooterQuestionPool();
    shooterState.queue = [];

    if (shooterState.pool.length === 0) {
      setShooterLog("クイズデータが見つからないため、出撃できません。", "fail");
      return;
    }

    shooterState.isOpen = true;
    shooterState.streak = 0;
    shooterState.round = 0;
    modal.classList.remove("hidden");
    document.body.style.overflow = "hidden";

    renderShooterHud();
    renderShooterQuestion();
    showShooterComm("作戦管制 ペッピー", "🐰", "ミッション開始。焦らず正しい選択肢を撃墜していこう。", 3400);
  }

  function closeShooterGameModal() {
    const { modal } = getCurrentShooterElements();
    if (!modal || modal.classList.contains("hidden")) return;
    shooterState.isOpen = false;
    if (shooterState.commTimerId) {
      clearTimeout(shooterState.commTimerId);
      shooterState.commTimerId = null;
    }
    const commWindow = document.getElementById("shooter-comm-window");
    if (commWindow) commWindow.classList.remove("is-active");
    modal.classList.add("hidden");
    document.body.style.overflow = "";
  }

  function handleShooterAnswer(selectedChoice) {
    if (!shooterState.current || shooterState.locked) return;

    shooterState.locked = true;
    const { question } = shooterState.current;
    const isCorrect = selectedChoice === question.correct;

    const { enemyListEl, nextBtn, modalInner } = getCurrentShooterElements();
    const enemyButtons = enemyListEl ? enemyListEl.querySelectorAll(".enemy-choice-btn") : [];

    enemyButtons.forEach((btn) => {
      const label = btn.getAttribute("data-shooter-choice");
      btn.disabled = true;
      if (label === selectedChoice) {
        btn.classList.add("is-targeted");
      }
      if (isCorrect && label === question.correct) {
        btn.classList.add("is-destroyed");
      }
      if (!isCorrect && label === question.correct) {
        btn.classList.add("is-counter");
      }
    });

    if (isCorrect) {
      shooterState.streak += 1;
      shooterState.totalKills += 1;
      shooterState.bestStreak = Math.max(shooterState.bestStreak, shooterState.streak);
      setShooterLog(
        `💥 撃墜成功！連続撃墜 ${shooterState.streak}。${question.explanation}`,
        "success"
      );
      if (shooterState.streak > 0 && shooterState.streak % 3 === 0) {
        showShooterComm("僚機 フォックス", "🦊", `ナイス！${shooterState.streak}連続撃墜だ！`, 2200);
      }
    } else {
      shooterState.streak = 0;
      if (modalInner) {
        modalInner.classList.add("is-counterattack");
      }
      setShooterLog(
        `⚠ 反撃を受けた！正解は ${question.correct}。${question.explanation}`,
        "fail"
      );
      showShooterComm("作戦管制 ペッピー", "🐰", `正解は ${question.correct} だ。次は確実にいこう。`, 2600);
    }

    renderShooterHud();
    if (nextBtn) {
      nextBtn.disabled = false;
      nextBtn.textContent = "次の敵編隊へ進む ▶";
    }
  }

  // --------------------------------------------------------------------------
  // ① トップヘッダー進捗＆残り時間更新
  // --------------------------------------------------------------------------
  function renderHeaderProgress() {
    let totalVideos = 0;
    let totalDurationSec = 0;
    let completedCount = 0;
    let remainingSec = 0;
    let completedQuizzes = 0;

    COURSE_SECTIONS.forEach((sec) => {
      sec.videos.forEach((v) => {
        totalVideos += 1;
        totalDurationSec += v.durationSec || 120;
        if (state.completedVideos[v.id]) {
          completedCount += 1;
        } else {
          remainingSec += v.durationSec || 120;
        }
      });
      if (sec.quiz && isQuizCompleted(sec.quiz)) {
        completedQuizzes += 1;
      }
    });

    const percent = totalVideos > 0 ? Math.round((completedCount / totalVideos) * 100) : 0;
    const remainingMin = Math.ceil(remainingSec / 60);

    document.getElementById("completed-count").textContent = String(completedCount);
    document.getElementById("total-video-count").textContent = String(totalVideos);
    document.getElementById("completed-percent").textContent = String(percent);
    document.getElementById("quiz-completed-count").textContent = String(completedQuizzes);
    document.getElementById("remaining-minutes").textContent = String(remainingMin);

    const totalMin = Math.ceil(totalDurationSec / 60);
    const courseVideoTotalEl = document.getElementById("course-video-total");
    const courseTotalMinutesEl = document.getElementById("course-total-minutes");
    if (courseVideoTotalEl) courseVideoTotalEl.textContent = String(totalVideos);
    if (courseTotalMinutesEl) courseTotalMinutesEl.textContent = String(totalMin);

    const fillEl = document.getElementById("progress-bar-fill");
    const containerEl = document.getElementById("progress-bar-container");
    fillEl.style.width = `${percent}%`;
    containerEl.setAttribute("aria-valuenow", String(percent));
  }

  // --------------------------------------------------------------------------
  // ② ブラウザ上部ステージ（動画プレイヤー / 中項目クイズ）描画
  // --------------------------------------------------------------------------
  function renderUpperStage(reloadIframeOnly) {
    const currentIndex = SEQUENCE_ITEMS.findIndex((item) => item.id === state.activeItemId);
    const currentItem = currentIndex >= 0 ? SEQUENCE_ITEMS[currentIndex] : SEQUENCE_ITEMS[0];
    const prevItem = currentIndex > 0 ? SEQUENCE_ITEMS[currentIndex - 1] : null;
    const nextItem = currentIndex < SEQUENCE_ITEMS.length - 1 ? SEQUENCE_ITEMS[currentIndex + 1] : null;

    const sectionBadgeEl = document.getElementById("stage-section-badge");
    const statusBadgeEl = document.getElementById("stage-status-badge");
    const titleEl = document.getElementById("stage-title");
    const videoStageView = document.getElementById("video-stage-view");
    const quizStageView = document.getElementById("quiz-stage-view");

    sectionBadgeEl.textContent = `${currentItem.partLabel}：${currentItem.sectionTitle}`;

    if (currentItem.type === "video") {
      videoStageView.classList.remove("hidden");
      quizStageView.classList.add("hidden");

      const v = currentItem.video;
      const isDone = Boolean(state.completedVideos[v.id]);
      titleEl.textContent = `再生中：${v.id} ${v.title}`;
      statusBadgeEl.textContent = isDone ? "✓ 視聴完了" : `未完了（目安 ${v.duration}）`;
      statusBadgeEl.classList.toggle("is-completed", isDone);

      // プレイヤー描画
      const playerWrapper = document.getElementById("player-wrapper");
      const driveInfo = resolveDriveUrls(DRIVE_VIDEOS[v.id]);

      if (driveInfo.hasUrl) {
        if (driveInfo.isMp4) {
          playerWrapper.innerHTML = `<video src="${escapeHtml(driveInfo.previewUrl)}" controls playsinline></video>`;
        } else {
          playerWrapper.innerHTML = `<iframe src="${escapeHtml(driveInfo.previewUrl)}" title="${escapeHtml(v.id + " " + v.title)}" allow="autoplay; fullscreen" allowfullscreen></iframe>`;
        }
      } else {
        playerWrapper.innerHTML = `
          <div class="player-placeholder">
            <div class="placeholder-icon" aria-hidden="true">🎬</div>
            <span class="placeholder-id-badge">学習目標 ID: ${escapeHtml(v.id)} • 再生時間 ${escapeHtml(v.duration)}</span>
            <h3 class="placeholder-title">${escapeHtml(v.id)} ${escapeHtml(v.title)}</h3>
            <p class="placeholder-desc">
              ここで「概念の解説 ＋ 理解度確認クイズ1問」の動画がブラウザ上で再生されます。
            </p>
            <div class="placeholder-code">
              data.js の DRIVE_VIDEOS["${escapeHtml(v.id)}"] にGoogleドライブの共有URLまたはファイルIDを設定すると埋め込み再生されます
            </div>
          </div>
        `;
      }

      if (reloadIframeOnly) return;

      // 前後ボタン設定
      const btnPrev = document.getElementById("btn-prev-item");
      btnPrev.disabled = !prevItem;
      btnPrev.textContent = prevItem
        ? prevItem.type === "quiz"
          ? `◀ 前のクイズ（${prevItem.id}）`
          : `◀ 前の動画（${prevItem.id}）`
        : "◀ 前の動画";

      const btnCompleteNext = document.getElementById("btn-complete-next");
      btnCompleteNext.disabled = false;
      if (nextItem) {
        if (nextItem.type === "quiz") {
          btnCompleteNext.textContent = `✓ 視聴完了にして「🎓 ${nextItem.partLabel}クイズ」へ進む ▶`;
        } else {
          btnCompleteNext.textContent = `✓ 視聴完了にして次の動画（${nextItem.id}）へ ▶`;
        }
      } else {
        btnCompleteNext.textContent = "✓ 視聴完了にする";
      }

      // 別タブ直リンク設定
      const btnExternal = document.getElementById("btn-open-external");
      if (driveInfo.hasUrl) {
        btnExternal.href = driveInfo.viewUrl;
        btnExternal.classList.remove("is-disabled-link");
        btnExternal.title = "別タブでGoogleドライブの動画を直接開きます";
      } else {
        btnExternal.href = "#";
        btnExternal.classList.add("is-disabled-link");
        btnExternal.title = "data.js にGoogleドライブURLを設定すると有効になります";
      }
    } else {
      // 中項目 実践理解度クイズはアコーディオン内に表示（上部ステージは案内表示）
      videoStageView.classList.remove("hidden");
      quizStageView.classList.remove("hidden");
      quizStageView.classList.add("hidden");

      const quiz = currentItem.quiz;
      const score = getQuizScore(quiz);
      const completed = isQuizCompleted(quiz);

      titleEl.textContent = `🎓 ${quiz.title}（下の「コースの内容」に表示中）`;
      statusBadgeEl.textContent = completed
        ? `✓ 全問回答済み（正解 ${score.correct}/${score.total}問）`
        : `回答中（${score.answered}/${score.total}問）`;
      statusBadgeEl.classList.toggle("is-completed", completed);

      const playerWrapper = document.getElementById("player-wrapper");
      playerWrapper.innerHTML = `
        <div class="player-placeholder">
          <div class="placeholder-icon" aria-hidden="true">📝</div>
          <span class="placeholder-id-badge">${escapeHtml(quiz.id)} 実践理解度クイズ</span>
          <h3 class="placeholder-title">${escapeHtml(quiz.title)}</h3>
          <p class="placeholder-desc">クイズは下の「コースの内容」内に表示されています。選択肢をタップして回答してください。</p>
        </div>
      `;

      if (reloadIframeOnly) return;

      const btnPrev = document.getElementById("btn-prev-item");
      btnPrev.disabled = !prevItem;
      btnPrev.textContent = prevItem
        ? prevItem.type === "quiz"
          ? `◀ 前のクイズ（${prevItem.id}）`
          : `◀ 前の動画（${prevItem.id}）`
        : "◀ 前の動画";

      const btnCompleteNext = document.getElementById("btn-complete-next");
      btnCompleteNext.disabled = true;
      btnCompleteNext.textContent = "📝 下のクイズに回答してください";

      const btnExternal = document.getElementById("btn-open-external");
      btnExternal.href = "#";
      btnExternal.classList.add("is-disabled-link");
      btnExternal.title = "クイズ表示中は利用できません";
    }
  }

  // --------------------------------------------------------------------------
  // 中項目クイズ問題リスト描画
  // --------------------------------------------------------------------------
  function renderQuizQuestions(quiz, container) {
    if (!container) return;
    const answers = state.quizAnswers[quiz.id] || {};
    const wrongOnly = Boolean(state.quizFilterWrongOnly[quiz.id]);

    const targetQuestions = wrongOnly
      ? quiz.questions.filter((q) => answers[q.id] && answers[q.id] !== q.correct)
      : quiz.questions;

    if (wrongOnly && targetQuestions.length === 0) {
      container.innerHTML = `
        <div class="quiz-card">
          <p class="quiz-question-text">🎉 現在、間違えている問題はありません！</p>
          <button type="button" class="btn-control btn-secondary" data-quiz-action="show-all" data-quiz-id="${escapeHtml(quiz.id)}">
            全${quiz.questions.length}問を表示する
          </button>
        </div>
      `;
      return;
    }

    container.innerHTML = targetQuestions
      .map((q) => {
        const originalIdx = quiz.questions.findIndex((item) => item.id === q.id) + 1;
        const selected = answers[q.id] || null;
        const isCorrect = selected === q.correct;

        const choicesHtml = q.choices
          .map((c) => {
            let stateClass = "";
            if (selected) {
              if (c.label === selected && isCorrect) {
                stateClass = "is-selected-correct";
              } else if (c.label === selected && !isCorrect) {
                stateClass = "is-selected-wrong";
              } else if (c.label === q.correct) {
                stateClass = "is-correct-hint";
              }
            }
            return `
              <button
                type="button"
                class="quiz-choice-btn ${stateClass}"
                data-quiz-id="${escapeHtml(quiz.id)}"
                data-question-id="${escapeHtml(q.id)}"
                data-choice="${escapeHtml(c.label)}"
              >
                <span class="choice-label-circle">${escapeHtml(c.label)}</span>
                <span>${escapeHtml(c.text)}</span>
              </button>
            `;
          })
          .join("");

        const feedbackHtml = selected
          ? `
            <div class="quiz-feedback-box ${isCorrect ? "feedback-correct" : "feedback-wrong"}">
              <div class="feedback-header">
                ${isCorrect ? `⭕ 正解！（正解：${escapeHtml(q.correct)}）` : `❌ もう一度確認！（あなたの回答：${escapeHtml(selected)} ／ 正解：${escapeHtml(q.correct)}）`}
              </div>
              <div>${escapeHtml(q.explanation)}</div>
            </div>
          `
          : "";

        return `
          <div class="quiz-card">
            <div class="quiz-card-meta">
              <span class="quiz-q-number">第${originalIdx}問</span>
              <span class="quiz-goal-badge">${escapeHtml(q.goalRef)}</span>
              <span class="quiz-pattern-badge">出題形式：${escapeHtml(q.pattern)}</span>
            </div>
            <p class="quiz-question-text">${escapeHtml(q.question)}</p>
            <div class="quiz-choices-list">
              ${choicesHtml}
            </div>
            ${feedbackHtml}
          </div>
        `;
      })
      .join("");
  }

  // --------------------------------------------------------------------------
  // ③ ブラウザ下部：「コースの内容」アコーディオン描画
  // --------------------------------------------------------------------------
  function renderCourseSections() {
    // セクション0の開閉状態を反映
    const sec0El = document.querySelector('.accordion-item[data-section-id="sec0"]');
    if (sec0El) {
      const isOpen = Boolean(state.openSections.sec0);
      sec0El.classList.toggle("is-open", isOpen);
      const headerBtn = sec0El.querySelector(".accordion-header");
      if (headerBtn) headerBtn.setAttribute("aria-expanded", String(isOpen));
    }

    const container = document.getElementById("dynamic-sections-container");
    container.innerHTML = COURSE_SECTIONS.map((sec) => {
      const isOpen = state.openSections[sec.id] !== false;
      const doneVideos = sec.videos.filter((v) => state.completedVideos[v.id]).length;
      const quizDone = sec.quiz && isQuizCompleted(sec.quiz);

      const videosHtml = sec.videos
        .map((v) => {
          const isActive = state.activeItemId === v.id;
          const isChecked = Boolean(state.completedVideos[v.id]);
          const driveInfo = resolveDriveUrls(DRIVE_VIDEOS[v.id]);

          return `
            <li class="curriculum-row ${isActive ? "is-active" : ""}">
              <div class="row-left">
                <button
                  type="button"
                  class="check-btn ${isChecked ? "is-checked" : ""}"
                  data-toggle-video="${escapeHtml(v.id)}"
                  aria-label="${escapeHtml(v.id + " " + v.title)} の完了チェックを切り替え"
                  title="完了チェックを切り替え"
                >
                  <span class="check-box-visual">✓</span>
                </button>
                <button
                  type="button"
                  class="row-title-btn"
                  data-select-item="${escapeHtml(v.id)}"
                >
                  <span aria-hidden="true">🎬</span>
                  <span class="row-id-num">${escapeHtml(v.id)}</span>
                  <span>${escapeHtml(v.title)}</span>
                  ${isActive ? '<span class="playing-indicator">再生中</span>' : ""}
                </button>
              </div>
              <div class="row-right">
                <button
                  type="button"
                  class="btn-row-play"
                  data-select-item="${escapeHtml(v.id)}"
                >
                  ▶ 上部で再生
                </button>
                <a
                  href="${driveInfo.hasUrl ? escapeHtml(driveInfo.viewUrl) : "#"}"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="btn-row-external ${driveInfo.hasUrl ? "" : "is-disabled-link"}"
                  title="${driveInfo.hasUrl ? "別タブで直接動画を開く" : "data.js にGoogleドライブURLを設定すると有効になります"}"
                  aria-label="${escapeHtml(v.id)} を別タブで開く"
                >
                  ↗
                </a>
                <span class="row-duration">${escapeHtml(v.duration)}</span>
              </div>
            </li>
          `;
        })
        .join("");

      let quizRowHtml = "";
      if (sec.quiz) {
        const isQuizActive = state.activeItemId === sec.quiz.id;
        const score = getQuizScore(sec.quiz);
        const quizIndex = SEQUENCE_ITEMS.findIndex((item) => item.id === sec.quiz.id);
        const prevItem = quizIndex > 0 ? SEQUENCE_ITEMS[quizIndex - 1] : null;
        const nextItem = quizIndex >= 0 && quizIndex < SEQUENCE_ITEMS.length - 1
          ? SEQUENCE_ITEMS[quizIndex + 1]
          : null;
        quizRowHtml = `
          <li class="curriculum-row is-quiz-row ${isQuizActive ? "is-active" : ""}" data-quiz-row-id="${escapeHtml(sec.quiz.id)}">
            <div class="row-left">
              <div class="check-btn ${quizDone ? "is-checked" : ""}" aria-hidden="true">
                <span class="check-box-visual">✓</span>
              </div>
              <button
                type="button"
                class="row-title-btn"
                data-open-quiz="${escapeHtml(sec.quiz.id)}"
              >
                <span aria-hidden="true">🎓</span>
                <span>${escapeHtml(sec.quiz.title)}</span>
                ${isQuizActive ? '<span class="playing-indicator">挑戦中</span>' : ""}
              </button>
            </div>
            <div class="row-right">
              <button
                type="button"
                class="btn-row-play btn-row-quiz"
                data-open-quiz="${escapeHtml(sec.quiz.id)}"
              >
                📝 クイズを開始
              </button>
              <span class="row-duration">${score.correct}/${score.total}問</span>
            </div>
          </li>
          ${isQuizActive ? `
            <li class="curriculum-quiz-inline" id="inline-quiz-${escapeHtml(sec.quiz.id)}">
              <div class="quiz-intro-bar">
                <p class="quiz-subtitle">${escapeHtml(sec.quiz.subtitle)}</p>
                <div class="quiz-score-status">正解数: ${score.correct} / ${score.total} 問</div>
              </div>
              <div id="quiz-questions-container-${escapeHtml(sec.quiz.id)}" class="quiz-questions-container"></div>
              <div class="quiz-footer-bar">
                <button type="button" class="btn-control btn-secondary" data-quiz-action="prev" data-quiz-id="${escapeHtml(sec.quiz.id)}" ${prevItem ? "" : "disabled"}>◀ セクションの動画へ戻る</button>
                <div class="quiz-footer-actions">
                  <button type="button" class="btn-control btn-outline" data-quiz-action="retry-wrong" data-quiz-id="${escapeHtml(sec.quiz.id)}">🔄 間違えた問題だけ解き直す</button>
                  <button type="button" class="btn-control btn-outline" data-quiz-action="reset-all" data-quiz-id="${escapeHtml(sec.quiz.id)}">すべて最初から解き直す</button>
                  <button type="button" class="btn-control btn-primary" data-quiz-action="next" data-quiz-id="${escapeHtml(sec.quiz.id)}" ${nextItem ? "" : "disabled"}>${nextItem ? `次の動画（${escapeHtml(nextItem.id)} ${escapeHtml(nextItem.video.title)}）へ進む ▶` : "全コース学習完了！"}</button>
                </div>
              </div>
            </li>
          ` : ""}
        `;
      }

      return `
        <div class="accordion-item ${isOpen ? "is-open" : ""}" data-section-id="${escapeHtml(sec.id)}">
          <button type="button" class="accordion-header" data-toggle-section="${escapeHtml(sec.id)}" aria-expanded="${String(isOpen)}">
            <div class="accordion-title-wrap">
              <span class="accordion-chevron" aria-hidden="true">▼</span>
              <span class="accordion-title">${escapeHtml(sec.partLabel)}：${escapeHtml(sec.title)}</span>
            </div>
            <span class="accordion-meta">${doneVideos}/${sec.videos.length}本の動画完了 • クイズ${quizDone ? "完了" : "未完了"}</span>
          </button>
          <div class="accordion-body">
            <ul class="curriculum-list">
              ${videosHtml}
              ${quizRowHtml}
            </ul>
          </div>
        </div>
      `;
    }).join("");

    COURSE_SECTIONS.forEach((sec) => {
      if (!sec.quiz) return;
      if (state.activeItemId !== sec.quiz.id) return;
      const quizContainer = document.getElementById(`quiz-questions-container-${sec.quiz.id}`);
      renderQuizQuestions(sec.quiz, quizContainer);
    });
  }

  // --------------------------------------------------------------------------
  // アイテム選択＆上部ステージへのスムーズスクロール
  // --------------------------------------------------------------------------
  function selectItem(itemId, scrollToTopStage) {
    state.activeItemId = itemId;
    const item = SEQUENCE_ITEMS.find((i) => i.id === itemId);
    if (item) {
      state.openSections[item.sectionId] = true;
    }
    saveState();
    renderAll();

    if (scrollToTopStage) {
      const stageEl = document.getElementById("upper-stage");
      if (stageEl) {
        const y = stageEl.getBoundingClientRect().top + window.scrollY - 76;
        window.scrollTo({ top: Math.max(0, y), behavior: "smooth" });
      }
    }
  }

  // --------------------------------------------------------------------------
  // 60分学習タイマー制御
  // --------------------------------------------------------------------------
  function formatTimer(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function renderTimer() {
    const displayEl = document.getElementById("timer-display");
    const toggleBtn = document.getElementById("btn-timer-toggle");
    displayEl.textContent = formatTimer(state.timerRemainingSec);
    displayEl.classList.toggle("timer-warning", state.timerRemainingSec <= 10 * 60);
    toggleBtn.textContent = state.timerRunning ? "一時停止" : "開始";
  }

  function toggleTimer() {
    if (state.timerRunning) {
      clearInterval(timerIntervalId);
      timerIntervalId = null;
      state.timerRunning = false;
      renderTimer();
      saveState();
    } else {
      if (state.timerRemainingSec <= 0) {
        state.timerRemainingSec = INITIAL_TIMER_SEC;
      }
      state.timerRunning = true;
      renderTimer();
      timerIntervalId = setInterval(() => {
        if (state.timerRemainingSec > 0) {
          state.timerRemainingSec -= 1;
          renderTimer();
          if (state.timerRemainingSec % 5 === 0) {
            saveState();
          }
        } else {
          clearInterval(timerIntervalId);
          timerIntervalId = null;
          state.timerRunning = false;
          renderTimer();
          saveState();
        }
      }, 1000);
    }
  }

  function resetTimer() {
    if (timerIntervalId) {
      clearInterval(timerIntervalId);
      timerIntervalId = null;
    }
    state.timerRunning = false;
    state.timerRemainingSec = INITIAL_TIMER_SEC;
    renderTimer();
    saveState();
  }

  // --------------------------------------------------------------------------
  // HTMLエスケープ
  // --------------------------------------------------------------------------
  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // --------------------------------------------------------------------------
  // 全体再描画
  // --------------------------------------------------------------------------
  function renderAll() {
    renderHeaderProgress();
    renderUpperStage(false);
    renderCourseSections();
    renderTimer();
  }

  // --------------------------------------------------------------------------
  // イベントリスナー登録
  // --------------------------------------------------------------------------
  function bindEvents() {
    // セクション0のアコーディオン開閉
    const sec0Header = document.querySelector('.accordion-item[data-section-id="sec0"] .accordion-header');
    if (sec0Header) {
      sec0Header.addEventListener("click", () => {
        state.openSections.sec0 = !state.openSections.sec0;
        saveState();
        renderCourseSections();
      });
    }

    // 端末別ガイドタブ切替
    document.querySelectorAll(".device-tab").forEach((tabBtn) => {
      tabBtn.addEventListener("click", () => {
        const device = tabBtn.getAttribute("data-device");
        document.querySelectorAll(".device-tab").forEach((b) => {
          const active = b === tabBtn;
          b.classList.toggle("active", active);
          b.setAttribute("aria-selected", String(active));
        });
        document.querySelectorAll(".device-panel").forEach((panel) => {
          panel.classList.toggle("active", panel.id === `panel-${device}`);
        });
      });
    });

    // すべて展開 / すべて折りたたむ
    document.getElementById("btn-expand-all").addEventListener("click", () => {
      state.openSections = { sec0: true, sec1: true, sec2: true, sec3: true };
      saveState();
      renderCourseSections();
    });

    document.getElementById("btn-collapse-all").addEventListener("click", () => {
      state.openSections = { sec0: false, sec1: false, sec2: false, sec3: false };
      saveState();
      renderCourseSections();
    });

    const launchSortieBtn = document.getElementById("btn-launch-sortie");
    if (launchSortieBtn) {
      launchSortieBtn.addEventListener("click", () => {
        window.location.href = "./star_quiz_64.html";
      });
    }

    const shooterModal = document.getElementById("shooter-game-modal");
    const shooterCloseBtn = document.getElementById("btn-shooter-close");
    const shooterNextBtn = document.getElementById("btn-shooter-next");

    if (shooterCloseBtn) {
      shooterCloseBtn.addEventListener("click", closeShooterGameModal);
    }

    if (shooterModal) {
      shooterModal.addEventListener("click", (e) => {
        if (e.target === shooterModal) {
          closeShooterGameModal();
          return;
        }

        const choiceBtn = e.target.closest(".enemy-choice-btn");
        if (choiceBtn) {
          const choice = choiceBtn.getAttribute("data-shooter-choice");
          handleShooterAnswer(choice);
        }
      });
    }

    if (shooterNextBtn) {
      shooterNextBtn.addEventListener("click", () => {
        renderShooterQuestion();
      });
    }

    // 動的セクション内のクリック委譲（アコーディオン開閉・動画選択・チェック切替）
    document.getElementById("dynamic-sections-container").addEventListener("click", (e) => {
      const toggleSectionBtn = e.target.closest("[data-toggle-section]");
      if (toggleSectionBtn) {
        const secId = toggleSectionBtn.getAttribute("data-toggle-section");
        state.openSections[secId] = state.openSections[secId] === false;
        saveState();
        renderCourseSections();
        return;
      }

      const toggleVideoBtn = e.target.closest("[data-toggle-video]");
      if (toggleVideoBtn) {
        const videoId = toggleVideoBtn.getAttribute("data-toggle-video");
        state.completedVideos[videoId] = !state.completedVideos[videoId];
        saveState();
        renderHeaderProgress();
        renderCourseSections();
        if (state.activeItemId === videoId) {
          const badge = document.getElementById("stage-status-badge");
          const item = SEQUENCE_ITEMS.find((i) => i.id === videoId);
          const done = Boolean(state.completedVideos[videoId]);
          badge.textContent = done ? "✓ 視聴完了" : `未完了（目安 ${item.video.duration}）`;
          badge.classList.toggle("is-completed", done);
        }
        return;
      }

      const openQuizBtn = e.target.closest("[data-open-quiz]");
      if (openQuizBtn) {
        const quizId = openQuizBtn.getAttribute("data-open-quiz");
        selectItem(quizId, false);
        setTimeout(() => {
          const inlineQuiz = document.getElementById(`inline-quiz-${quizId}`);
          if (inlineQuiz) {
            inlineQuiz.scrollIntoView({ behavior: "smooth", block: "nearest" });
          }
        }, 0);
        return;
      }

      const choiceBtn = e.target.closest(".quiz-choice-btn");
      if (choiceBtn) {
        const quizId = choiceBtn.getAttribute("data-quiz-id");
        const questionId = choiceBtn.getAttribute("data-question-id");
        const choice = choiceBtn.getAttribute("data-choice");

        if (!state.quizAnswers[quizId]) {
          state.quizAnswers[quizId] = {};
        }
        state.quizAnswers[quizId][questionId] = choice;
        saveState();
        renderAll();
        return;
      }

      const quizActionBtn = e.target.closest("[data-quiz-action]");
      if (quizActionBtn) {
        const action = quizActionBtn.getAttribute("data-quiz-action");
        const quizId = quizActionBtn.getAttribute("data-quiz-id");
        const quiz = getQuizById(quizId);
        if (!quiz) return;

        if (action === "show-all") {
          state.quizFilterWrongOnly[quiz.id] = false;
          saveState();
          renderAll();
          return;
        }

        if (action === "retry-wrong") {
          const answers = state.quizAnswers[quiz.id] || {};
          const wrongQuestionIds = quiz.questions
            .filter((q) => answers[q.id] && answers[q.id] !== q.correct)
            .map((q) => q.id);

          if (wrongQuestionIds.length === 0) {
            state.quizFilterWrongOnly[quiz.id] = true;
            saveState();
            renderAll();
            return;
          }

          wrongQuestionIds.forEach((qId) => {
            delete state.quizAnswers[quiz.id][qId];
          });
          state.quizFilterWrongOnly[quiz.id] = false;
          saveState();
          renderAll();
          return;
        }

        if (action === "reset-all") {
          state.quizAnswers[quiz.id] = {};
          state.quizFilterWrongOnly[quiz.id] = false;
          saveState();
          renderAll();
          return;
        }

        const idx = SEQUENCE_ITEMS.findIndex((i) => i.id === quiz.id);
        if (idx < 0) return;

        if (action === "prev" && idx > 0) {
          selectItem(SEQUENCE_ITEMS[idx - 1].id, true);
          return;
        }

        if (action === "next" && idx < SEQUENCE_ITEMS.length - 1) {
          selectItem(SEQUENCE_ITEMS[idx + 1].id, true);
          return;
        }
      }

      const selectItemBtn = e.target.closest("[data-select-item]");
      if (selectItemBtn) {
        const itemId = selectItemBtn.getAttribute("data-select-item");
        selectItem(itemId, true);
      }
    });

    // プレイヤー直下：前の動画
    document.getElementById("btn-prev-item").addEventListener("click", () => {
      const idx = SEQUENCE_ITEMS.findIndex((i) => i.id === state.activeItemId);
      if (idx > 0) {
        selectItem(SEQUENCE_ITEMS[idx - 1].id, true);
      }
    });

    // プレイヤー直下：視聴完了にして次へ進む
    document.getElementById("btn-complete-next").addEventListener("click", () => {
      const idx = SEQUENCE_ITEMS.findIndex((i) => i.id === state.activeItemId);
      const current = SEQUENCE_ITEMS[idx];
      if (current && current.type === "video") {
        state.completedVideos[current.id] = true;
      }
      if (idx >= 0 && idx < SEQUENCE_ITEMS.length - 1) {
        const next = SEQUENCE_ITEMS[idx + 1];
        if (next.type === "quiz") {
          selectItem(next.id, false);
          setTimeout(() => {
            const inlineQuiz = document.getElementById(`inline-quiz-${next.id}`);
            if (inlineQuiz) {
              inlineQuiz.scrollIntoView({ behavior: "smooth", block: "nearest" });
            }
          }, 0);
        } else {
          selectItem(next.id, true);
        }
      } else {
        saveState();
        renderAll();
      }
    });

    // プレイヤー直下：再読み込み
    document.getElementById("btn-reload-video").addEventListener("click", () => {
      renderUpperStage(true);
    });

    // タイマー操作
    document.getElementById("btn-timer-toggle").addEventListener("click", toggleTimer);
    document.getElementById("btn-timer-reset").addEventListener("click", resetTimer);

    // 「1. このアプリの使い方」画像の全画面拡大モーダル開閉・クリック位置ズーム・スクロール移動
    const guideImg = document.getElementById("guide-setup-image");
    const guideHint = document.getElementById("guide-image-hint");
    const imageModal = document.getElementById("guide-image-modal");
    const imageModalBody = document.getElementById("guide-image-modal-body");
    const imageModalTitle = document.getElementById("image-modal-title");
    const modalImg = document.getElementById("guide-modal-img");
    const zoomModalBtn = document.getElementById("btn-zoom-image-modal");
    const closeModalBtn = document.getElementById("btn-close-image-modal");

    // 画像内の相対座標 (0.0〜1.0) がモーダル表示領域の中央に来るようスクロール位置を調整
    const scrollModalToPoint = (relX, relY) => {
      if (!imageModalBody || !modalImg) return;
      const clampedX = Math.max(0, Math.min(1, typeof relX === "number" ? relX : 0.5));
      const clampedY = Math.max(0, Math.min(1, typeof relY === "number" ? relY : 0));
      const bodyRect = imageModalBody.getBoundingClientRect();
      const imgRect = modalImg.getBoundingClientRect();

      const targetViewportX = imgRect.left + clampedX * imgRect.width;
      const targetViewportY = imgRect.top + clampedY * imgRect.height;
      const centerViewportX = bodyRect.left + imageModalBody.clientWidth / 2;
      const centerViewportY = bodyRect.top + imageModalBody.clientHeight / 2;

      imageModalBody.scrollLeft += targetViewportX - centerViewportX;
      imageModalBody.scrollTop += targetViewportY - centerViewportY;
    };

    // 現在のモーダル表示中央が画像上のどの相対座標 (relX, relY) にあたるかを取得
    const getCurrentModalCenterRel = () => {
      if (!imageModalBody || !modalImg) return { relX: 0.5, relY: 0.2 };
      const bodyRect = imageModalBody.getBoundingClientRect();
      const imgRect = modalImg.getBoundingClientRect();
      if (imgRect.width <= 0 || imgRect.height <= 0) return { relX: 0.5, relY: 0.2 };

      const centerViewportX = bodyRect.left + imageModalBody.clientWidth / 2;
      const centerViewportY = bodyRect.top + imageModalBody.clientHeight / 2;
      return {
        relX: Math.max(0, Math.min(1, (centerViewportX - imgRect.left) / imgRect.width)),
        relY: Math.max(0, Math.min(1, (centerViewportY - imgRect.top) / imgRect.height))
      };
    };

    const setModalZoom = (zoomed, focusRelX, focusRelY) => {
      if (!modalImg || !zoomModalBtn) return;
      const centerBefore = getCurrentModalCenterRel();
      const targetX = typeof focusRelX === "number" ? focusRelX : centerBefore.relX;
      const targetY = typeof focusRelY === "number" ? focusRelY : centerBefore.relY;

      modalImg.classList.toggle("is-zoomed-xl", zoomed);
      zoomModalBtn.textContent = zoomed ? "➖ 全体表示に戻す" : "🔍 さらに拡大";
      if (imageModalTitle) {
        imageModalTitle.textContent = zoomed
          ? "🔍 拡大中：上下左右にスクロール・ドラッグして移動できます（再クリックで縮小）"
          : "🔍 見たい箇所をクリック（タップ）するとその部分が拡大されます";
      }

      scrollModalToPoint(targetX, targetY);
    };

    const openGuideImageModal = (initialRelX, initialRelY, startZoomed) => {
      if (!imageModal) return;
      imageModal.classList.remove("hidden");
      document.body.style.overflow = "hidden";
      if (imageModalBody) {
        imageModalBody.scrollTop = 0;
        imageModalBody.scrollLeft = 0;
      }
      setModalZoom(Boolean(startZoomed), initialRelX, initialRelY);
      if (closeModalBtn) {
        closeModalBtn.focus();
      }
    };

    const closeGuideImageModal = () => {
      if (!imageModal || imageModal.classList.contains("hidden")) return;
      imageModal.classList.add("hidden");
      setModalZoom(false, 0.5, 0);
      document.body.style.overflow = "";
      if (guideImg) {
        guideImg.focus();
      }
    };

    if (guideImg) {
      guideImg.addEventListener("click", (e) => {
        const rect = guideImg.getBoundingClientRect();
        const relX = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
        const relY = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.2;
        // 虫眼鏡でクリックした箇所を中心に拡大した状態で開く
        openGuideImageModal(relX, relY, true);
      });
      guideImg.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openGuideImageModal(0.5, 0.15, true);
        }
      });
    }
    if (guideHint) {
      guideHint.addEventListener("click", () => openGuideImageModal(0.5, 0.15, false));
    }
    if (zoomModalBtn) {
      zoomModalBtn.addEventListener("click", () => {
        const isZoomed = modalImg && modalImg.classList.contains("is-zoomed-xl");
        setModalZoom(!isZoomed);
      });
    }

    // モーダル内画像のドラッグスクロール＆クリック位置での拡大/縮小切り替え
    let isDraggingModal = false;
    let dragMoved = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let dragStartScrollLeft = 0;
    let dragStartScrollTop = 0;

    if (imageModalBody) {
      imageModalBody.addEventListener("mousedown", (e) => {
        if (!modalImg || !modalImg.classList.contains("is-zoomed-xl")) return;
        if (e.button !== 0) return;
        isDraggingModal = true;
        dragMoved = false;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        dragStartScrollLeft = imageModalBody.scrollLeft;
        dragStartScrollTop = imageModalBody.scrollTop;
        imageModalBody.classList.add("is-dragging");
        e.preventDefault();
      });

      window.addEventListener("mousemove", (e) => {
        if (!isDraggingModal || !imageModalBody) return;
        const dx = e.clientX - dragStartX;
        const dy = e.clientY - dragStartY;
        if (Math.abs(dx) > 5 || Math.abs(dy) > 5) {
          dragMoved = true;
        }
        imageModalBody.scrollLeft = dragStartScrollLeft - dx;
        imageModalBody.scrollTop = dragStartScrollTop - dy;
      });

      window.addEventListener("mouseup", () => {
        if (!isDraggingModal) return;
        isDraggingModal = false;
        if (imageModalBody) {
          imageModalBody.classList.remove("is-dragging");
        }
      });

      imageModalBody.addEventListener("click", (e) => {
        if (dragMoved) {
          dragMoved = false;
          return;
        }
        if (e.target === imageModalBody) {
          closeGuideImageModal();
        }
      });
    }

    if (modalImg) {
      modalImg.addEventListener("click", (e) => {
        e.stopPropagation();
        if (dragMoved) {
          dragMoved = false;
          return;
        }
        const rect = modalImg.getBoundingClientRect();
        const relX = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
        const relY = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
        const isZoomed = modalImg.classList.contains("is-zoomed-xl");
        setModalZoom(!isZoomed, relX, relY);
      });
    }
    if (closeModalBtn) {
      closeModalBtn.addEventListener("click", closeGuideImageModal);
    }
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeShooterGameModal();
        closeGuideImageModal();
      }
    });
  }

  // 初期化実行
  loadState();
  bindEvents();
  renderAll();
})();
