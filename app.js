/**
 * AIエージェント完全マスター講座 - メインアプリケーションロジック
 * 要件対応：
 * - FR-01〜04: Udemy「コースの内容」4セクション構成＋ブラウザ上部再生＋はじめにガイド
 * - FR-05〜06: 進捗バー・残り時間・60分学習タイマー＋localStorage自動保存
 * - FR-07: Googleドライブ /preview 埋め込み＋再読み込み＋ /view 別タブ直リンク
 * - FR-08〜09: 中項目別（第1〜3部）実践理解度クイズ＋即時解説
 */

(function () {
  "use strict";

  const COURSE_STATE_KEY = "dott_ai_agent_course_state_v1";
  const INITIAL_TIMER_SEC = 60 * 60; // 60分

  // 全アイテム（全動画 → 全クイズQ1〜Q3）の順序リストを構築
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
  });
  COURSE_SECTIONS.forEach((sec) => {
    if (sec.quiz) {
      SEQUENCE_ITEMS.push({
        type: "quiz",
        id: sec.quiz.id,
        sectionId: "secQuiz",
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
    openSections: { sec0: true, sec1: true, sec2: true, sec3: true, secQuiz: true },
    timerRemainingSec: INITIAL_TIMER_SEC,
    timerRunning: false
  };

  let timerIntervalId = null;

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
      if (nextItem) {
        if (nextItem.type === "quiz") {
          btnCompleteNext.textContent = `✓ 視聴完了にして「${nextItem.partLabel}クイズ」へ進む ▶`;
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
      // 中項目 実践理解度クイズ表示
      videoStageView.classList.add("hidden");
      quizStageView.classList.remove("hidden");

      const quiz = currentItem.quiz;
      const score = getQuizScore(quiz);
      const completed = isQuizCompleted(quiz);

      titleEl.textContent = `${quiz.title}`;
      statusBadgeEl.textContent = completed
        ? `✓ 全問回答済み（正解 ${score.correct}/${score.total}問）`
        : `回答中（${score.answered}/${score.total}問）`;
      statusBadgeEl.classList.toggle("is-completed", completed);

      document.getElementById("quiz-subtitle").textContent = quiz.subtitle;
      document.getElementById("quiz-score-status").textContent = `正解数: ${score.correct} / ${score.total} 問`;

      renderQuizQuestions(quiz);

      const prevQuizLabel = prevItem
        ? prevItem.type === "quiz"
          ? `◀ 前のクイズ（${prevItem.partLabel}）へ戻る`
          : "◀ 動画一覧の最後へ戻る"
        : "◀ 戻る";
      const btnQuizPrev = document.getElementById("btn-quiz-prev");
      if (btnQuizPrev) {
        btnQuizPrev.disabled = !prevItem;
        btnQuizPrev.textContent = prevQuizLabel;
      }
      const btnQuizPrevTop = document.getElementById("btn-quiz-prev-top");
      if (btnQuizPrevTop) {
        btnQuizPrevTop.disabled = !prevItem;
        btnQuizPrevTop.textContent = prevQuizLabel;
      }

      const btnQuizNext = document.getElementById("btn-quiz-next-section");
      if (nextItem) {
        btnQuizNext.disabled = false;
        btnQuizNext.textContent =
          nextItem.type === "quiz"
            ? `次のクイズ（${nextItem.partLabel}）へ進む ▶`
            : `次の動画（${nextItem.id} ${nextItem.video.title}）へ進む ▶`;
      } else {
        btnQuizNext.disabled = true;
        btnQuizNext.textContent = "全コース学習完了！";
      }
    }
  }

  // --------------------------------------------------------------------------
  // 中項目クイズ問題リスト描画
  // --------------------------------------------------------------------------
  function renderQuizQuestions(quiz) {
    const container = document.getElementById("quiz-questions-container");
    const answers = state.quizAnswers[quiz.id] || {};

    container.innerHTML = quiz.questions
      .map((q, idx) => {
        const originalIdx = idx + 1;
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
    const videoSectionsHtml = COURSE_SECTIONS.map((sec) => {
      const isOpen = state.openSections[sec.id] !== false;
      const doneVideos = sec.videos.filter((v) => state.completedVideos[v.id]).length;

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
                  ▶ 再生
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

      return `
        <div class="accordion-item ${isOpen ? "is-open" : ""}" data-section-id="${escapeHtml(sec.id)}">
          <button type="button" class="accordion-header" data-toggle-section="${escapeHtml(sec.id)}" aria-expanded="${String(isOpen)}">
            <div class="accordion-title-wrap">
              <span class="accordion-chevron" aria-hidden="true">▼</span>
              <span class="accordion-title">${escapeHtml(sec.partLabel)}：${escapeHtml(sec.title)}</span>
            </div>
            <span class="accordion-meta">${doneVideos}/${sec.videos.length}本の動画完了</span>
          </button>
          <div class="accordion-body">
            <ul class="curriculum-list">
              ${videosHtml}
            </ul>
          </div>
        </div>
      `;
    }).join("");

    // 実践理解度クイズを一覧の一番下にまとめて表示
    const quizSections = COURSE_SECTIONS.filter((sec) => sec.quiz);
    const isQuizSectionOpen = state.openSections.secQuiz !== false;
    const doneQuizzes = quizSections.filter((sec) => isQuizCompleted(sec.quiz)).length;
    const quizRowsHtml = quizSections
      .map((sec) => {
        const quizDone = isQuizCompleted(sec.quiz);
        const isQuizActive = state.activeItemId === sec.quiz.id;
        const score = getQuizScore(sec.quiz);
        return `
          <li class="curriculum-row is-quiz-row ${isQuizActive ? "is-active" : ""}">
            <div class="row-left">
              <div class="check-btn ${quizDone ? "is-checked" : ""}" aria-hidden="true">
                <span class="check-box-visual">✓</span>
              </div>
              <button
                type="button"
                class="row-title-btn"
                data-select-item="${escapeHtml(sec.quiz.id)}"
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
                data-select-item="${escapeHtml(sec.quiz.id)}"
              >
                📝 クイズを開始
              </button>
              <span class="row-duration">${score.correct}/${score.total}問</span>
            </div>
          </li>
        `;
      })
      .join("");

    const quizSectionHtml =
      quizSections.length > 0
        ? `
        <div class="accordion-item ${isQuizSectionOpen ? "is-open" : ""}" data-section-id="secQuiz">
          <button type="button" class="accordion-header" data-toggle-section="secQuiz" aria-expanded="${String(isQuizSectionOpen)}">
            <div class="accordion-title-wrap">
              <span class="accordion-chevron" aria-hidden="true">▼</span>
              <span class="accordion-title">実践理解度クイズ（第1部〜第3部）</span>
            </div>
            <span class="accordion-meta">${doneQuizzes}/${quizSections.length}部完了</span>
          </button>
          <div class="accordion-body">
            <ul class="curriculum-list">
              ${quizRowsHtml}
            </ul>
          </div>
        </div>
      `
        : "";

    container.innerHTML = videoSectionsHtml + quizSectionHtml;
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
      state.openSections = { sec0: true, sec1: true, sec2: true, sec3: true, secQuiz: true };
      saveState();
      renderCourseSections();
    });

    document.getElementById("btn-collapse-all").addEventListener("click", () => {
      state.openSections = { sec0: false, sec1: false, sec2: false, sec3: false, secQuiz: false };
      saveState();
      renderCourseSections();
    });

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
        selectItem(SEQUENCE_ITEMS[idx + 1].id, true);
      } else {
        saveState();
        renderAll();
      }
    });

    // プレイヤー直下：再読み込み
    document.getElementById("btn-reload-video").addEventListener("click", () => {
      renderUpperStage(true);
    });

    // クイズ選択肢クリック（イベント委譲）
    document.getElementById("quiz-questions-container").addEventListener("click", (e) => {
      const choiceBtn = e.target.closest(".quiz-choice-btn");
      if (!choiceBtn) return;
      const quizId = choiceBtn.getAttribute("data-quiz-id");
      const questionId = choiceBtn.getAttribute("data-question-id");
      const choice = choiceBtn.getAttribute("data-choice");

      if (!state.quizAnswers[quizId]) {
        state.quizAnswers[quizId] = {};
      }
      state.quizAnswers[quizId][questionId] = choice;
      saveState();
      renderHeaderProgress();
      renderUpperStage(false);
      renderCourseSections();
    });

    // クイズ上部・下部ボタン群
    const handleQuizPrev = () => {
      const idx = SEQUENCE_ITEMS.findIndex((i) => i.id === state.activeItemId);
      if (idx > 0) {
        selectItem(SEQUENCE_ITEMS[idx - 1].id, true);
      }
    };
    const btnQuizPrevTop = document.getElementById("btn-quiz-prev-top");
    if (btnQuizPrevTop) {
      btnQuizPrevTop.addEventListener("click", handleQuizPrev);
    }
    const btnQuizPrev = document.getElementById("btn-quiz-prev");
    if (btnQuizPrev) {
      btnQuizPrev.addEventListener("click", handleQuizPrev);
    }

    document.getElementById("btn-quiz-reset-all").addEventListener("click", () => {
      const current = SEQUENCE_ITEMS.find((i) => i.id === state.activeItemId);
      if (!current || current.type !== "quiz") return;
      state.quizAnswers[current.quiz.id] = {};
      saveState();
      renderAll();
    });

    document.getElementById("btn-quiz-next-section").addEventListener("click", () => {
      const idx = SEQUENCE_ITEMS.findIndex((i) => i.id === state.activeItemId);
      if (idx >= 0 && idx < SEQUENCE_ITEMS.length - 1) {
        selectItem(SEQUENCE_ITEMS[idx + 1].id, true);
      }
    });

    // タイマー操作
    document.getElementById("btn-timer-toggle").addEventListener("click", toggleTimer);
    document.getElementById("btn-timer-reset").addEventListener("click", resetTimer);

    // 「1. このアプリの使い方」画像の全画面表示・2本指ピンチアウト拡大・1本指スクロール移動
    const guideImg = document.getElementById("guide-setup-image");
    const guideHint = document.getElementById("guide-image-hint");
    const imageModal = document.getElementById("guide-image-modal");
    const imageModalBody = document.getElementById("guide-image-modal-body");
    const imageModalTitle = document.getElementById("image-modal-title");
    const modalImg = document.getElementById("guide-modal-img");
    const zoomModalBtn = document.getElementById("btn-zoom-image-modal");
    const closeModalBtn = document.getElementById("btn-close-image-modal");

    const MIN_MODAL_SCALE = 1;
    const MAX_MODAL_SCALE = 4;
    let currentModalScale = 1;
    let lastPinchEndTime = 0;

    // 全体表示（scale=1）時の基準画像幅を計算
    const getModalBaseWidth = () => {
      if (!imageModalBody) return 760;
      const style = window.getComputedStyle(imageModalBody);
      const padLeft = parseFloat(style.paddingLeft) || 0;
      const padRight = parseFloat(style.paddingRight) || 0;
      const availableWidth = Math.max(240, imageModalBody.clientWidth - padLeft - padRight);
      return Math.min(availableWidth, 820);
    };

    // 画像内の相対座標 (0.0〜1.0) が指定した画面座標 (anchorClientX, anchorClientY) またはモーダル中央に来るようスクロール位置を調整
    const scrollModalToPoint = (relX, relY, anchorClientX, anchorClientY) => {
      if (!imageModalBody || !modalImg) return;
      const clampedX = Math.max(0, Math.min(1, typeof relX === "number" ? relX : 0.5));
      const clampedY = Math.max(0, Math.min(1, typeof relY === "number" ? relY : 0));
      const bodyRect = imageModalBody.getBoundingClientRect();
      const imgRect = modalImg.getBoundingClientRect();

      const targetViewportX = imgRect.left + clampedX * imgRect.width;
      const targetViewportY = imgRect.top + clampedY * imgRect.height;
      const destViewportX =
        typeof anchorClientX === "number"
          ? anchorClientX
          : bodyRect.left + imageModalBody.clientWidth / 2;
      const destViewportY =
        typeof anchorClientY === "number"
          ? anchorClientY
          : bodyRect.top + imageModalBody.clientHeight / 2;

      imageModalBody.scrollLeft += targetViewportX - destViewportX;
      imageModalBody.scrollTop += targetViewportY - destViewportY;
    };

    // 現在のモーダル表示中央（または指定した画面座標）が画像上のどの相対座標 (relX, relY) にあたるかを取得
    const getModalPointRel = (clientX, clientY) => {
      if (!imageModalBody || !modalImg) return { relX: 0.5, relY: 0.2 };
      const bodyRect = imageModalBody.getBoundingClientRect();
      const imgRect = modalImg.getBoundingClientRect();
      if (imgRect.width <= 0 || imgRect.height <= 0) return { relX: 0.5, relY: 0.2 };

      const refX = typeof clientX === "number" ? clientX : bodyRect.left + imageModalBody.clientWidth / 2;
      const refY = typeof clientY === "number" ? clientY : bodyRect.top + imageModalBody.clientHeight / 2;
      return {
        relX: Math.max(0, Math.min(1, (refX - imgRect.left) / imgRect.width)),
        relY: Math.max(0, Math.min(1, (refY - imgRect.top) / imgRect.height))
      };
    };

    // 指定倍率 (1.0〜4.0) を適用し、2本指の中心座標を維持するようスクロールを調整
    const setModalScale = (nextScale, focusRelX, focusRelY, anchorClientX, anchorClientY) => {
      if (!modalImg) return;
      const clampedScale = Math.max(
        MIN_MODAL_SCALE,
        Math.min(MAX_MODAL_SCALE, typeof nextScale === "number" ? nextScale : 1)
      );
      const centerBefore = getModalPointRel(anchorClientX, anchorClientY);
      const targetX = typeof focusRelX === "number" ? focusRelX : centerBefore.relX;
      const targetY = typeof focusRelY === "number" ? focusRelY : centerBefore.relY;

      currentModalScale = clampedScale;
      const isZoomed = currentModalScale > 1.03;

      modalImg.classList.toggle("is-zoomed-xl", isZoomed);
      if (isZoomed) {
        const baseWidth = getModalBaseWidth();
        modalImg.style.width = `${Math.round(baseWidth * currentModalScale)}px`;
        modalImg.style.maxWidth = "none";
      } else {
        modalImg.style.width = "";
        modalImg.style.maxWidth = "";
      }

      if (zoomModalBtn) {
        zoomModalBtn.classList.toggle("hidden", !isZoomed);
        zoomModalBtn.textContent = "↺ 全体表示に戻す";
      }
      if (imageModalTitle) {
        imageModalTitle.textContent = isZoomed
          ? `🔍 拡大中（${Math.round(currentModalScale * 100)}%）：2本指で拡大縮小 ／ 1本指でスクロール移動できます`
          : "🤏 画面に2本の指を当てて外側へ広げる（ピンチアウト）と拡大できます";
      }

      scrollModalToPoint(targetX, targetY, anchorClientX, anchorClientY);
    };

    const openGuideImageModal = (initialRelX, initialRelY, initialScale, anchorClientX, anchorClientY) => {
      if (!imageModal) return;
      const wasHidden = imageModal.classList.contains("hidden");
      imageModal.classList.remove("hidden");
      document.body.style.overflow = "hidden";
      if (wasHidden && imageModalBody) {
        imageModalBody.scrollTop = 0;
        imageModalBody.scrollLeft = 0;
      }
      const scaleToApply = typeof initialScale === "number" ? initialScale : MIN_MODAL_SCALE;
      setModalScale(scaleToApply, initialRelX, initialRelY, anchorClientX, anchorClientY);
      if (wasHidden && closeModalBtn) {
        closeModalBtn.focus();
      }
    };

    const closeGuideImageModal = () => {
      if (!imageModal || imageModal.classList.contains("hidden")) return;
      imageModal.classList.add("hidden");
      setModalScale(MIN_MODAL_SCALE, 0.5, 0);
      document.body.style.overflow = "";
      if (guideImg) {
        guideImg.focus();
      }
    };

    const getTouchDistance = (t0, t1) => Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
    const getTouchMidpoint = (t0, t1) => ({
      x: (t0.clientX + t1.clientX) / 2,
      y: (t0.clientY + t1.clientY) / 2
    });

    if (guideImg) {
      // タップ（クリック）時は拡大せず全体表示（100%）で全画面モーダルを開く
      guideImg.addEventListener("click", () => {
        if (Date.now() - lastPinchEndTime < 400) return;
        openGuideImageModal(0.5, 0, MIN_MODAL_SCALE);
      });
      guideImg.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openGuideImageModal(0.5, 0, MIN_MODAL_SCALE);
        }
      });

      // 通常表示の画像上で直接2本指を当てて外側へ広げた（ピンチアウトした）場合も全画面モーダルで連続拡大
      let inlinePinchActive = false;
      let inlineStartDist = 0;
      let inlinePinchRelX = 0.5;
      let inlinePinchRelY = 0.2;
      let inlineGestureRelX = 0.5;
      let inlineGestureRelY = 0.2;

      guideImg.addEventListener(
        "gesturestart",
        (e) => {
          e.preventDefault();
          const rect = guideImg.getBoundingClientRect();
          inlineGestureRelX = rect.width > 0 ? Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) : 0.5;
          inlineGestureRelY = rect.height > 0 ? Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)) : 0.2;
          openGuideImageModal(inlineGestureRelX, inlineGestureRelY, MIN_MODAL_SCALE);
        },
        { passive: false }
      );

      guideImg.addEventListener(
        "gesturechange",
        (e) => {
          e.preventDefault();
          if (inlinePinchActive) return;
          if (typeof e.scale === "number" && e.scale > 0) {
            openGuideImageModal(inlineGestureRelX, inlineGestureRelY, e.scale, e.clientX, e.clientY);
          }
        },
        { passive: false }
      );

      guideImg.addEventListener(
        "gestureend",
        (e) => {
          e.preventDefault();
          lastPinchEndTime = Date.now();
        },
        { passive: false }
      );

      guideImg.addEventListener(
        "touchstart",
        (e) => {
          if (e.touches.length >= 2) {
            e.preventDefault();
            const dist = getTouchDistance(e.touches[0], e.touches[1]);
            if (dist > 8) {
              inlinePinchActive = true;
              inlineStartDist = dist;
              const mid = getTouchMidpoint(e.touches[0], e.touches[1]);
              const rect = guideImg.getBoundingClientRect();
              inlinePinchRelX = rect.width > 0 ? Math.max(0, Math.min(1, (mid.x - rect.left) / rect.width)) : 0.5;
              inlinePinchRelY = rect.height > 0 ? Math.max(0, Math.min(1, (mid.y - rect.top) / rect.height)) : 0.2;
              openGuideImageModal(inlinePinchRelX, inlinePinchRelY, MIN_MODAL_SCALE);
            }
          }
        },
        { passive: false }
      );

      guideImg.addEventListener(
        "touchmove",
        (e) => {
          if (!inlinePinchActive || e.touches.length < 2) return;
          e.preventDefault();
          const dist = getTouchDistance(e.touches[0], e.touches[1]);
          const ratio = inlineStartDist > 0 ? dist / inlineStartDist : 1;
          const mid = getTouchMidpoint(e.touches[0], e.touches[1]);
          openGuideImageModal(inlinePinchRelX, inlinePinchRelY, ratio, mid.x, mid.y);
        },
        { passive: false }
      );

      const endInlinePinch = () => {
        if (!inlinePinchActive) return;
        inlinePinchActive = false;
        lastPinchEndTime = Date.now();
      };
      guideImg.addEventListener("touchend", endInlinePinch);
      guideImg.addEventListener("touchcancel", endInlinePinch);
    }

    if (guideHint) {
      guideHint.addEventListener("click", () => openGuideImageModal(0.5, 0, MIN_MODAL_SCALE));
    }
    if (zoomModalBtn) {
      zoomModalBtn.addEventListener("click", () => {
        setModalScale(MIN_MODAL_SCALE, 0.5, 0);
      });
    }

    // モーダル内画像の2本指ピンチアウト拡大縮小・1本指タッチ移動・マウスドラッグ移動（タップ拡大は行わない）
    let isDraggingModal = false;
    let dragMoved = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let dragStartScrollLeft = 0;
    let dragStartScrollTop = 0;

    let modalPinchActive = false;
    let modalPinchStartDist = 0;
    let modalPinchStartScale = 1;
    let modalPinchRelX = 0.5;
    let modalPinchRelY = 0.5;

    let modalTouchPanActive = false;
    let touchPanStartX = 0;
    let touchPanStartY = 0;
    let touchPanStartScrollLeft = 0;
    let touchPanStartScrollTop = 0;

    let gestureStartScale = 1;
    let gestureRelX = 0.5;
    let gestureRelY = 0.5;

    if (imageModal) {
      // iPad Safariでモーダルヘッダーごとブラウザズームされるのを防ぎ、トラックパッドピンチ等にも対応
      imageModal.addEventListener(
        "gesturestart",
        (e) => {
          e.preventDefault();
          gestureStartScale = currentModalScale;
          const rel = getModalPointRel(e.clientX, e.clientY);
          gestureRelX = rel.relX;
          gestureRelY = rel.relY;
        },
        { passive: false }
      );
      imageModal.addEventListener(
        "gesturechange",
        (e) => {
          e.preventDefault();
          if (modalPinchActive) return;
          if (typeof e.scale === "number" && e.scale > 0) {
            setModalScale(gestureStartScale * e.scale, gestureRelX, gestureRelY, e.clientX, e.clientY);
          }
        },
        { passive: false }
      );
      imageModal.addEventListener(
        "gestureend",
        (e) => {
          e.preventDefault();
          lastPinchEndTime = Date.now();
        },
        { passive: false }
      );
    }

    if (imageModalBody) {
      imageModalBody.addEventListener(
        "touchstart",
        (e) => {
          if (e.touches.length >= 2) {
            // 2本指が画面に当たったらピンチアウト・ピンチインモードへ移行
            e.preventDefault();
            modalTouchPanActive = false;
            const dist = getTouchDistance(e.touches[0], e.touches[1]);
            if (dist > 8) {
              modalPinchActive = true;
              modalPinchStartDist = dist;
              modalPinchStartScale = currentModalScale;
              const mid = getTouchMidpoint(e.touches[0], e.touches[1]);
              const rel = getModalPointRel(mid.x, mid.y);
              modalPinchRelX = rel.relX;
              modalPinchRelY = rel.relY;
            }
          } else if (e.touches.length === 1 && !modalPinchActive) {
            // 1本指の場合はスクロール（パン）移動の準備
            modalTouchPanActive = true;
            dragMoved = false;
            touchPanStartX = e.touches[0].clientX;
            touchPanStartY = e.touches[0].clientY;
            touchPanStartScrollLeft = imageModalBody.scrollLeft;
            touchPanStartScrollTop = imageModalBody.scrollTop;
          }
        },
        { passive: false }
      );

      imageModalBody.addEventListener(
        "touchmove",
        (e) => {
          if (modalPinchActive && e.touches.length >= 2) {
            e.preventDefault();
            const dist = getTouchDistance(e.touches[0], e.touches[1]);
            if (modalPinchStartDist <= 0) return;
            const nextScale = modalPinchStartScale * (dist / modalPinchStartDist);
            const mid = getTouchMidpoint(e.touches[0], e.touches[1]);
            setModalScale(nextScale, modalPinchRelX, modalPinchRelY, mid.x, mid.y);
            return;
          }
          if (modalTouchPanActive && e.touches.length === 1) {
            e.preventDefault();
            const dx = e.touches[0].clientX - touchPanStartX;
            const dy = e.touches[0].clientY - touchPanStartY;
            if (Math.abs(dx) > 5 || Math.abs(dy) > 5) {
              dragMoved = true;
            }
            imageModalBody.scrollLeft = touchPanStartScrollLeft - dx;
            imageModalBody.scrollTop = touchPanStartScrollTop - dy;
          }
        },
        { passive: false }
      );

      const handleModalTouchEnd = (e) => {
        if (modalPinchActive && (!e.touches || e.touches.length < 2)) {
          modalPinchActive = false;
          lastPinchEndTime = Date.now();
          // 2本指から1本指になった場合、残った1本指でそのままスムーズにスクロール移動を継続できるようにする
          if (e.touches && e.touches.length === 1) {
            modalTouchPanActive = true;
            touchPanStartX = e.touches[0].clientX;
            touchPanStartY = e.touches[0].clientY;
            touchPanStartScrollLeft = imageModalBody.scrollLeft;
            touchPanStartScrollTop = imageModalBody.scrollTop;
          }
        }
        if (!e.touches || e.touches.length === 0) {
          modalTouchPanActive = false;
        }
      };
      imageModalBody.addEventListener("touchend", handleModalTouchEnd);
      imageModalBody.addEventListener("touchcancel", handleModalTouchEnd);

      // トラックパッドでの2本指ピンチ操作 (ctrlKey + wheel) にも対応
      imageModalBody.addEventListener(
        "wheel",
        (e) => {
          if (!e.ctrlKey) return;
          e.preventDefault();
          const rel = getModalPointRel(e.clientX, e.clientY);
          const zoomFactor = Math.exp(-e.deltaY * 0.01);
          setModalScale(currentModalScale * zoomFactor, rel.relX, rel.relY, e.clientX, e.clientY);
        },
        { passive: false }
      );

      imageModalBody.addEventListener("mousedown", (e) => {
        if (!modalImg || currentModalScale <= 1.03) return;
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
        if (Date.now() - lastPinchEndTime < 400) return;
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
      // 画像自体のタップでは拡大・縮小を行わず、モーダル背景クリックによる誤クローズのみ防止
      modalImg.addEventListener("click", (e) => {
        e.stopPropagation();
        dragMoved = false;
      });
    }
    if (closeModalBtn) {
      closeModalBtn.addEventListener("click", closeGuideImageModal);
    }
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeGuideImageModal();
      }
    });
  }

  // 初期化実行
  loadState();
  bindEvents();
  renderAll();
})();
