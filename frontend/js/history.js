/**
 * 饮食历史记录页面 — 按日期分组展示
 *
 * 功能：
 *  - 按日期分组（今天 / 昨天 / 更早）
 *  - 每日总热量 + 记录数概览
 *  - 点击展开/折叠查看详情
 *  - 左滑删除单条记录
 *  - 实时更新统计摘要
 */

import { db } from './database.js';
import { auth } from './auth.js';

(function () {
  'use strict';

  // ========================= 初始化 =========================

  window.addEventListener('DOMContentLoaded', () => {
    if (!auth || !auth.requireLogin || typeof auth.requireLogin !== 'function') {
      console.error('[History] auth 模块未加载');
      return;
    }
    if (!auth.requireLogin()) return;

    initHistoryPage();
  });

  function initHistoryPage() {
    const currentUser = auth.getCurrentUser();
    document.getElementById('userDisplay').textContent = '你好，' + currentUser.username;

    loadHistory(currentUser);
    loadSummary(currentUser);
    initSwipeToDelete();
    initLongPressDelete();
  }

  // ========================= 数据加载 =========================

  function loadHistory(currentUser) {
    const categorized = db.getRecordsCategorized(currentUser.id);
    const historyList = document.getElementById('historyList');
    const emptyState = document.getElementById('historyEmpty');

    // 检查是否有任何记录
    const totalRecords = (categorized.today?.records.length || 0)
      + (categorized.yesterday?.records.length || 0)
      + categorized.earlier.reduce((sum, g) => sum + g.records.length, 0);

    if (totalRecords === 0) {
      historyList.innerHTML = '';
      emptyState.style.display = 'block';
      return;
    }

    emptyState.style.display = 'none';

    let html = '';

    // 今天 — 按餐次分段展示
    if (categorized.today) {
      html += renderTodayGroupWithMeals(categorized.today);
    }

    // 昨天
    if (categorized.yesterday) {
      html += renderDateGroup(categorized.yesterday, '昨天', false);
    }

    // 更早
    categorized.earlier.forEach(group => {
      html += renderDateGroup(group, formatDateLabel(group.date), false);
    });

    historyList.innerHTML = html;
  }

  function loadSummary(currentUser) {
    const allRecords = db.getFoodRecords(currentUser.id);
    const totalRecords = allRecords.length;
    const dates = new Set(allRecords.map(r => r.date));
    const totalDays = dates.size;
    const totalCalories = db.calculateTotalCalories(allRecords);
    const avgCalories = totalDays > 0 ? Math.round(totalCalories / totalDays) : 0;

    document.getElementById('statTotalRecords').textContent = totalRecords;
    document.getElementById('statAvgCalories').textContent = avgCalories;
    document.getElementById('statTotalDays').textContent = totalDays;
  }

  // ========================= 渲染 =========================

  /** 今日记录：按餐次分组展示（早餐 / 午餐 / 晚餐 / 加餐） */
  function renderTodayGroupWithMeals(group) {
    const mealOrder = ['breakfast', 'lunch', 'dinner', 'snack'];
    const mealLabels = { breakfast: '🌅 早餐', lunch: '🌞 午餐', dinner: '🌙 晚餐', snack: '🍎 加餐' };
    const mealCalories = { breakfast: 0, lunch: 0, dinner: 0, snack: 0 };
    const mealRecords = { breakfast: [], lunch: [], dinner: [], snack: [] };

    // 将记录分配到各餐次
    group.records.forEach(r => {
      const mt = r.mealType || 'snack';
      if (mealRecords[mt]) {
        mealRecords[mt].push(r);
        mealCalories[mt] += r.calories;
      } else {
        mealRecords.snack.push(r);
        mealCalories.snack += r.calories;
      }
    });

    // 渲染各餐次
    const sections = mealOrder
      .filter(mt => mealRecords[mt].length > 0)
      .map(mt => {
        const records = mealRecords[mt];
        // 倒序（最新在前）
        records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        return `
        <div class="meal-section-divider">
          <div class="meal-section-divider-header">
            <span class="meal-section-divider-label">${mealLabels[mt]}</span>
            <span class="meal-section-divider-cal">${mealCalories[mt]} 千卡</span>
          </div>
          ${records.map(r => renderHistoryRecord(r)).join('')}
        </div>
      `;
      }).join('');

    const totalCal = group.total;
    const count = group.records.length;

    return `
    <div class="history-date-group history-date-group--open" data-date="${group.date}">
      <div class="history-date-header" onclick="toggleHistoryGroup(this)">
        <div class="history-date-info">
          <span class="history-date-label">今天</span>
          <span class="history-date-sub">${formatDateSub(group.date)}</span>
        </div>
        <div class="history-date-summary">
          <span class="history-date-calories">${totalCal} <small>千卡</small></span>
          <span class="history-date-count">${count} 条记录</span>
        </div>
        <span class="history-expand-icon">▾</span>
      </div>
      <div class="history-date-records">
        ${sections}
      </div>
    </div>
  `;
  }

  function renderDateGroup(group, label, openByDefault) {
    const totalCal = group.total;
    const count = group.records.length;

    return `
    <div class="history-date-group ${openByDefault ? 'history-date-group--open' : ''}" data-date="${group.date}">
      <div class="history-date-header" onclick="toggleHistoryGroup(this)">
        <div class="history-date-info">
          <span class="history-date-label">${label}</span>
          <span class="history-date-sub">${formatDateSub(group.date)}</span>
        </div>
        <div class="history-date-summary">
          <span class="history-date-calories">${totalCal} <small>千卡</small></span>
          <span class="history-date-count">${count} 条记录</span>
        </div>
        <span class="history-expand-icon">▾</span>
      </div>
      <div class="history-date-records">
        ${group.records.map(r => renderHistoryRecord(r)).join('')}
      </div>
    </div>
  `;
  }

  function renderHistoryRecord(record) {
    // 聚合餐食 → 可展开卡片
    if (record.recordType === 'meal' && record.items && record.items.length > 0) {
      return renderMealCard(record);
    }

    // 普通单条记录
    const thumbSrc = record.photo
      ? (record.photo.startsWith('data:') ? record.photo : db.getThumbnail(record.photo))
      : null;

    const photoHTML = thumbSrc
      ? `<div class="food-thumb-wrap"><img src="${thumbSrc}" class="food-thumbnail" loading="lazy" alt=""></div>`
      : '';

    const hasNutrition = record.protein_g > 0 || record.carbs_g > 0 || record.fat_g > 0;
    const nutritionHTML = hasNutrition
      ? `<div class="food-macros">
          <span class="macro macro-protein">P${record.protein_g.toFixed(1)}</span>
          <span class="macro macro-carbs">C${record.carbs_g.toFixed(1)}</span>
          <span class="macro macro-fat">F${record.fat_g.toFixed(1)}</span>
        </div>`
      : '';

    const aiBadge = record.confidence > 0
      ? `<span class="food-ai-badge" title="AI 识别 ${Math.round(record.confidence * 100)}%">🤖</span>`
      : '';

    const categoryLabel = record.category && record.category !== '其他'
      ? `<span class="history-category-tag">${record.category}</span>`
      : '';

    return `
    <div class="food-item food-item--history" data-id="${record.id}" style="--swipe-x: 0px;">
      <div class="food-item-inner">
        ${photoHTML}
        <div class="food-info">
          <div class="food-name">${aiBadge}${record.foodName} ${categoryLabel}</div>
          <div class="food-details">
            <span>${record.portion}</span>
            <span class="separator">•</span>
            <span>${record.time}</span>
          </div>
          ${nutritionHTML}
        </div>
        <div class="food-calories">
          <span class="calories-value">${record.calories}</span>
          <span class="calories-unit">千卡</span>
        </div>
      </div>
      <div class="food-swipe-action" onclick="deleteHistoryRecord('${record.id}')">
        <span>删除</span>
      </div>
    </div>
  `;
  }

  /** 渲染聚合餐食卡片（可展开查看菜品） */
  function renderMealCard(record) {
    const thumbSrc = record.photo
      ? (record.photo.startsWith('data:') ? record.photo : db.getThumbnail(record.photo))
      : null;
    const photoHTML = thumbSrc
      ? `<div class="food-thumb-wrap"><img src="${thumbSrc}" class="food-thumbnail" loading="lazy" alt=""></div>`
      : '';
    const itemCount = record.items.length;

    const itemsHTML = record.items.map((item, i) => `
      <div class="meal-sub-item">
        <span class="meal-sub-index">${i + 1}</span>
        <span class="meal-sub-name">${item.foodName}</span>
        ${item.category ? `<span class="meal-sub-category">${item.category}</span>` : ''}
        <span class="meal-sub-cal">${Math.round(item.calories)} kcal</span>
      </div>
    `).join('');

    return `
    <div class="food-item food-item--meal" data-id="${record.id}" style="--swipe-x: 0px;">
      <div class="food-item-inner" onclick="toggleMealExpand('${record.id}')">
        ${photoHTML}
        <div class="food-info">
          <div class="food-name">
            <span class="meal-batch-icon">🍽️</span>${record.foodName}
          </div>
          <div class="food-details">
            <span>${record.portion}</span>
            <span class="separator">•</span>
            <span>${record.time}</span>
            <span class="meal-expand-hint">▸ 查看${itemCount}道菜</span>
          </div>
          <div class="food-macros">
            <span class="macro macro-protein">P${record.protein_g.toFixed(1)}</span>
            <span class="macro macro-carbs">C${record.carbs_g.toFixed(1)}</span>
            <span class="macro macro-fat">F${record.fat_g.toFixed(1)}</span>
          </div>
        </div>
        <div class="food-calories">
          <span class="calories-value">${record.calories}</span>
          <span class="calories-unit">千卡</span>
        </div>
      </div>
      <div class="meal-items-list" id="mealItems_${record.id}">
        ${itemsHTML}
      </div>
      <div class="food-swipe-action" onclick="event.stopPropagation(); deleteHistoryRecord('${record.id}')">
        <span>删除</span>
      </div>
    </div>
  `;
  }

  /** 展开/折叠餐食卡片 */
  window.toggleMealExpand = function (recordId) {
    const itemsList = document.getElementById('mealItems_' + recordId);
    if (!itemsList) return;
    itemsList.classList.toggle('meal-items-list--open');
  };

  // ========================= 交互 =========================

  /** 展开/折叠日期分组 */
  window.toggleHistoryGroup = function (header) {
    const group = header.closest('.history-date-group');
    group.classList.toggle('history-date-group--open');
  };

  /** 删除记录 */
  window.deleteHistoryRecord = function (recordId) {
    const allRecords = db.getAllFoodRecords();
    const record = allRecords.find(r => r.id === recordId);
    const foodName = record ? record.foodName : '这条记录';

    if (confirm(`确定要删除「${foodName}」吗？此操作不可恢复。`)) {
      const result = db.deleteFoodRecord(recordId);
      if (result.success) {
        // 重新加载页面
        const currentUser = auth.getCurrentUser();
        loadHistory(currentUser);
        loadSummary(currentUser);
      }
    }
  };

  // ========================= 日期格式化 =========================

  function formatDateLabel(dateStr) {
    const d = new Date(dateStr);
    const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const m = d.getMonth() + 1;
    const day = d.getDate();
    const wd = weekdays[d.getDay()];
    return `${m}月${day}日 ${wd}`;
  }

  function formatDateSub(dateStr) {
    const d = new Date(dateStr);
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    const day = d.getDate();
    return `${y}年${m}月${day}日`;
  }

  // ========================= 左滑删除 =========================

  let swipeState = { target: null, startX: 0, startY: 0, offsetX: 0, openItem: null };

  function initSwipeToDelete() {
    const list = document.getElementById('historyList');
    if (!list) return;
    list.addEventListener('touchstart', onSwipeStart, { passive: false });
    list.addEventListener('touchmove', onSwipeMove, { passive: false });
    list.addEventListener('touchend', onSwipeEnd);
    document.addEventListener('click', closeOpenSwipe);
  }

  function onSwipeStart(e) {
    if (swipeState.openItem && swipeState.openItem !== e.target.closest('.food-item')) {
      closeOpenSwipe();
    }
    const item = e.target.closest('.food-item');
    if (!item) return;
    const touch = e.touches[0];
    swipeState.target = item;
    swipeState.startX = touch.clientX;
    swipeState.startY = touch.clientY;
    swipeState.offsetX = parseFloat(item.style.getPropertyValue('--swipe-x') || '0');
  }

  function onSwipeMove(e) {
    if (!swipeState.target) return;
    const touch = e.touches[0];
    const dx = touch.clientX - swipeState.startX;
    const dy = touch.clientY - swipeState.startY;
    if (Math.abs(dy) > Math.abs(dx)) { swipeState.target = null; return; }
    e.preventDefault();
    const newX = Math.min(0, Math.max(-120, swipeState.offsetX + dx));
    swipeState.target.style.setProperty('--swipe-x', newX + 'px');
  }

  function onSwipeEnd() {
    if (!swipeState.target) return;
    const currentX = parseFloat(swipeState.target.style.getPropertyValue('--swipe-x') || '0');
    if (currentX < -60) {
      swipeState.target.style.setProperty('--swipe-x', '-80px');
      swipeState.openItem = swipeState.target;
    } else {
      swipeState.target.style.setProperty('--swipe-x', '0px');
      closeOpenSwipe();
    }
    swipeState.target = null;
  }

  function closeOpenSwipe() {
    if (swipeState.openItem) {
      swipeState.openItem.style.setProperty('--swipe-x', '0px');
      swipeState.openItem = null;
    }
  }

  // ========================= 长按删除 =========================

  let longPressTimer = null;

  function initLongPressDelete() {
    const list = document.getElementById('historyList');
    if (!list) return;

    list.addEventListener('mousedown', (e) => {
      const item = e.target.closest('.food-item');
      if (!item) return;
      longPressTimer = setTimeout(() => {
        window.deleteHistoryRecord(item.dataset.id);
      }, 800);
    });
    list.addEventListener('mouseup', () => clearTimeout(longPressTimer));
    list.addEventListener('mouseleave', () => clearTimeout(longPressTimer));

    list.addEventListener('touchstart', (e) => {
      const item = e.target.closest('.food-item');
      if (!item) return;
      longPressTimer = setTimeout(() => {
        window.deleteHistoryRecord(item.dataset.id);
      }, 800);
    }, { passive: true });
    list.addEventListener('touchend', () => clearTimeout(longPressTimer));
    list.addEventListener('touchmove', () => clearTimeout(longPressTimer));
  }

})();

// ES Module → window 桥接（供动态生成的 HTML onclick 使用）
window.toggleHistoryGroup = window.toggleHistoryGroup;
window.deleteHistoryRecord = window.deleteHistoryRecord;
window.toggleMealExpand = window.toggleMealExpand;
window.db = db;
window.auth = auth;
