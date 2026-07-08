// 应用主逻辑
import { db } from './database.js';
import { auth } from './auth.js';
import { ImagePreprocessor } from './image-preprocessor.js';
import { ApiClient } from './api-client.js';
import { MockData } from './mockData.js';

// 页面加载时初始化
window.addEventListener('DOMContentLoaded', () => {
    // 检查登录状态
    if (!auth.requireLogin()) {
        return;
    }

    // 初始化页面
    initApp();

    // 等待 Chart.js 加载完成后初始化图表
    if (typeof Chart !== 'undefined') {
        initChart();
    } else {
        window.addEventListener('load', initChart);
    }
});

// 初始化应用
function initApp() {
    const currentUser = auth.getCurrentUser();

    // 显示用户名
    document.getElementById('userDisplay').textContent = `你好，${currentUser.username}`;

    // 设置今天的日期
    setTodayDate();

    // 加载目标
    loadDailyGoal();

    // 加载今日记录
    loadTodayRecords();

    // 初始化滑动删除 + 长按删除
    setTimeout(() => {
        initSwipeToDelete();
        initLongPressDelete();
    }, 300);
}

// 设置今天的日期
function setTodayDate() {
    const today = new Date();
    const dateStr = today.toLocaleDateString('zh-CN', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        weekday: 'long'
    });

    document.getElementById('currentDate').textContent = dateStr;

    // 设置表单默认日期和时间
    document.getElementById('foodDate').value = db.getTodayDate();
    document.getElementById('foodTime').value = db.getCurrentTime();
}

// 加载今日记录
function loadTodayRecords() {
    const currentUser = auth.getCurrentUser();
    const today = db.getTodayDate();
    const records = db.getFoodRecordsByDate(currentUser.id, today);

    displayFoodRecords(records);
    updateTotalCalories(records);
    updateProgress(records); // 更新进度条
}

// 显示饮食记录
function displayFoodRecords(records) {
    const foodList = document.getElementById('foodList');

    if (records.length === 0) {
        foodList.innerHTML = '<p class="empty-message">今天还没有记录，快来添加第一条吧！</p>';
        return;
    }

    // 按餐次分组
    const groupedRecords = {
        breakfast: [],
        lunch: [],
        dinner: [],
        snack: []
    };

    records.forEach(record => {
        groupedRecords[record.mealType].push(record);
    });

    // 餐次名称映射
    const mealTypeNames = {
        breakfast: '早餐',
        lunch: '午餐',
        dinner: '晚餐',
        snack: '加餐'
    };

    // 餐次图标
    const mealTypeIcons = {
        breakfast: '🌅',
        lunch: '🌞',
        dinner: '🌙',
        snack: '🍎'
    };

    let html = '';

    // 遍历每个餐次
    Object.keys(groupedRecords).forEach(mealType => {
        const mealRecords = groupedRecords[mealType];

        if (mealRecords.length > 0) {
            const mealTotal = db.calculateTotalCalories(mealRecords);

            html += `
        <div class="meal-section">
          <div class="meal-header">
            <span class="meal-icon">${mealTypeIcons[mealType]}</span>
            <h3>${mealTypeNames[mealType]}</h3>
            <span class="meal-calories">${mealTotal} 千卡</span>
          </div>
          <div class="meal-items">
      `;

            mealRecords.forEach(record => {
                html += createFoodRecordHTML(record);
            });

            html += `
          </div>
        </div>
      `;
        }
    });

    foodList.innerHTML = html;
}

// 创建单条饮食记录的 HTML（含滑动删除 + 营养信息）
function createFoodRecordHTML(record) {
    // 聚合餐食 → 可展开卡片
    if (record.recordType === 'meal' && record.items && record.items.length > 0) {
        return createMealCardHTML(record);
    }

    // 普通单条记录
    const thumbSrc = record.photo
        ? (record.photo.startsWith('data:') ? record.photo : db.getThumbnail(record.photo))
        : null;
    const photoHTML = thumbSrc
        ? `<div class="food-thumb-wrap"><img src="${thumbSrc}" alt="${record.foodName}" class="food-thumbnail" loading="lazy"></div>`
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
        ? `<span class="food-ai-badge" title="AI 识别 置信度${Math.round(record.confidence * 100)}%">🤖</span>`
        : '';

    return `
    <div class="food-item" data-id="${record.id}" style="--swipe-x: 0px;">
      <div class="food-item-inner">
        ${photoHTML}
        <div class="food-info">
          <div class="food-name">${aiBadge}${record.foodName}</div>
          <div class="food-details">
            <span>${record.portion}</span>
            <span class="separator">•</span>
            <span>${record.time}</span>
            ${record.category ? `<span class="separator">•</span><span>${record.category}</span>` : ''}
          </div>
          ${nutritionHTML}
        </div>
        <div class="food-calories">
          <span class="calories-value">${record.calories}</span>
          <span class="calories-unit">千卡</span>
        </div>
      </div>
      <div class="food-swipe-action" onclick="handleDeleteRecord('${record.id}')">
        <span>删除</span>
      </div>
    </div>
  `;
}

function createMealCardHTML(record) {
    const thumbSrc = record.photo
        ? (record.photo.startsWith('data:') ? record.photo : db.getThumbnail(record.photo))
        : null;
    const photoHTML = thumbSrc
        ? `<div class="food-thumb-wrap"><img src="${thumbSrc}" alt="" class="food-thumbnail" loading="lazy"></div>`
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
                    <span class="meal-expand-hint">▸ ${itemCount}道菜</span>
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
        <div class="food-swipe-action" onclick="event.stopPropagation(); handleDeleteRecord('${record.id}')">
            <span>删除</span>
        </div>
    </div>
  `;
}

// 更新总卡路里
function updateTotalCalories(records) {
    const total = db.calculateTotalCalories(records);
    document.getElementById('totalCalories').textContent = total.toFixed(0);
}

// 处理添加饮食记录
function handleAddFood(event) {
    event.preventDefault();

    const currentUser = auth.getCurrentUser();
    if (!currentUser) {
        showError('请先登录');
        return;
    }

    const foodData = {
        foodName: document.getElementById('foodName').value.trim(),
        calories: document.getElementById('calories').value,
        portion: document.getElementById('portion').value.trim(),
        mealType: document.getElementById('mealType').value,
        date: document.getElementById('foodDate').value,
        time: document.getElementById('foodTime').value,
        photo: currentPhotoData || null
    };

    // 添加到数据库
    const result = db.addFoodRecord(currentUser.id, foodData);

    if (result.success) {
        console.log('[App] ✅ 手动添加成功:', foodData.foodName, foodData.calories, 'kcal');
        showSuccess('添加成功！');

        // 清空表单
        document.getElementById('addFoodForm').reset();
        document.getElementById('foodDate').value = db.getTodayDate();
        document.getElementById('foodTime').value = db.getCurrentTime();
        document.getElementById('portion').value = '1份';

        // 清空照片
        removePhoto();
        currentPhotoData = null;

        // 刷新 UI
        refreshTodayUI();
    } else {
        showError(result.message);
    }
}

// 展开/折叠聚合餐食卡片
function toggleMealExpand(recordId) {
    const itemsList = document.getElementById('mealItems_' + recordId);
    if (itemsList) {
        itemsList.classList.toggle('meal-items-list--open');
    }
}

// 处理删除记录
function handleDeleteRecord(recordId) {
    // 获取记录名用于提示
    const allRecords = db.getAllFoodRecords();
    const record = allRecords.find(r => r.id === recordId);
    const foodName = record ? record.foodName : '这条记录';

    if (confirm(`确定要删除「${foodName}」吗？`)) {
        const result = db.deleteFoodRecord(recordId);

        if (result.success) {
            showSuccess('已删除：' + foodName);
            refreshTodayUI();
        } else {
            showError('删除失败');
        }
    }
}

// ========== 左滑删除交互 ==========

let swipeState = {
    target: null,
    startX: 0,
    startY: 0,
    offsetX: 0,
    openItem: null,  // 当前打开的项
};

/** 绑定滑动事件到食物列表项 */
function initSwipeToDelete() {
    const foodList = document.getElementById('foodList');
    if (!foodList) return;

    foodList.addEventListener('touchstart', onSwipeStart, { passive: false });
    foodList.addEventListener('touchmove', onSwipeMove, { passive: false });
    foodList.addEventListener('touchend', onSwipeEnd);
    // 点击其他地方时关闭已打开的项
    document.addEventListener('click', closeOpenSwipe);
}

function onSwipeStart(e) {
    // 关闭之前打开的项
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

    // 竖直滑动 → 不拦截（让页面滚动）
    if (Math.abs(dy) > Math.abs(dx)) {
        swipeState.target = null;
        return;
    }

    e.preventDefault();

    const newX = Math.min(0, Math.max(-120, swipeState.offsetX + dx));
    swipeState.target.style.setProperty('--swipe-x', newX + 'px');
}

function onSwipeEnd(e) {
    if (!swipeState.target) return;

    const currentX = parseFloat(swipeState.target.style.getPropertyValue('--swipe-x') || '0');

    if (currentX < -60) {
        // 打开删除区域
        swipeState.target.style.setProperty('--swipe-x', '-80px');
        swipeState.openItem = swipeState.target;
    } else {
        // 回弹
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

/** 长按删除（桌面端备选方案） */
let longPressTimer = null;

function initLongPressDelete() {
    const foodList = document.getElementById('foodList');
    if (!foodList) return;

    foodList.addEventListener('mousedown', (e) => {
        const item = e.target.closest('.food-item');
        if (!item) return;
        const recordId = item.dataset.id;
        longPressTimer = setTimeout(() => {
            handleDeleteRecord(recordId);
        }, 800);
    });

    foodList.addEventListener('mouseup', () => clearTimeout(longPressTimer));
    foodList.addEventListener('mouseleave', () => clearTimeout(longPressTimer));
    // 也支持触屏长按
    foodList.addEventListener('touchstart', (e) => {
        const item = e.target.closest('.food-item');
        if (!item) return;
        const recordId = item.dataset.id;
        longPressTimer = setTimeout(() => {
            handleDeleteRecord(recordId);
        }, 800);
    }, { passive: true });
    foodList.addEventListener('touchend', () => clearTimeout(longPressTimer));
    foodList.addEventListener('touchmove', () => clearTimeout(longPressTimer));
}

// 处理退出登录
function handleLogout() {
    if (confirm('确定要退出登录吗？')) {
        auth.logout();
    }
}

// 显示错误信息
function showError(message) {
    const errorDiv = document.getElementById('addFoodError');
    const successDiv = document.getElementById('addFoodSuccess');

    errorDiv.textContent = message;
    successDiv.textContent = '';

    setTimeout(() => {
        errorDiv.textContent = '';
    }, 3000);
}

// 显示成功信息
function showSuccess(message) {
    const errorDiv = document.getElementById('addFoodError');
    const successDiv = document.getElementById('addFoodSuccess');

    successDiv.textContent = message;
    errorDiv.textContent = '';

    setTimeout(() => {
        successDiv.textContent = '';
    }, 3000);
}

// ========== 每日目标和进度管理 ==========

// 加载每日目标
function loadDailyGoal() {
    const currentUser = auth.getCurrentUser();
    const goal = db.getDailyGoal(currentUser.id);

    document.getElementById('goalValue').textContent = goal;
    document.getElementById('goalInput').value = goal;
}

// 显示目标编辑器
function showGoalEditor() {
    document.getElementById('goalDisplay').style.display = 'none';
    document.getElementById('goalEditor').style.display = 'flex';
    document.getElementById('goalInput').focus();
}

// 取消目标编辑
function cancelGoalEdit() {
    document.getElementById('goalDisplay').style.display = 'flex';
    document.getElementById('goalEditor').style.display = 'none';

    // 恢复原值
    const currentUser = auth.getCurrentUser();
    const goal = db.getDailyGoal(currentUser.id);
    document.getElementById('goalInput').value = goal;
}

// 保存目标
function saveGoal() {
    const currentUser = auth.getCurrentUser();
    const newGoal = parseInt(document.getElementById('goalInput').value);

    // 验证输入
    if (isNaN(newGoal) || newGoal < 500 || newGoal > 5000) {
        alert('请输入有效的目标值（500-5000千卡）');
        return;
    }

    // 保存到数据库
    db.setDailyGoal(currentUser.id, newGoal);

    // 更新显示
    document.getElementById('goalValue').textContent = newGoal;
    document.getElementById('goalDisplay').style.display = 'flex';
    document.getElementById('goalEditor').style.display = 'none';

    // 重新计算进度
    const today = db.getTodayDate();
    const records = db.getFoodRecordsByDate(currentUser.id, today);
    updateProgress(records);

    showSuccess('目标已更新！');
}

// 更新进度条（现为圆形进度环）
function updateProgress(records) {
    const currentUser = auth.getCurrentUser();
    const goal = db.getDailyGoal(currentUser.id);
    const totalCalories = db.calculateTotalCalories(records);

    // 获取今日运动消耗
    const todayDate = db.getTodayDate();
    const exerciseRecords = db.getExerciseRecords(currentUser.id, todayDate);
    const totalBurned = db.calculateTotalBurned(exerciseRecords);

    // 计算净摄入（摄入 - 消耗）
    const netCalories = totalCalories - totalBurned;

    // 计算进度百分比（基于摄入量）
    const percentage = (totalCalories / goal) * 100;

    // 更新圆形进度环
    const progressRingCircle = document.getElementById('progressRingCircle');
    if (progressRingCircle) {
        // SVG圆环的周长 = 2 * π * r = 2 * π * 85 ≈ 534.07
        const circumference = 2 * Math.PI * 85;

        // 根据百分比计算偏移量（从100%开始逆时针填充）
        const offset = circumference - (Math.min(percentage, 100) / 100) * circumference;
        progressRingCircle.style.strokeDashoffset = offset;

        // 根据是否超标设置颜色（基于净摄入判断）
        if (netCalories > goal) {
            progressRingCircle.classList.add('over-goal');
        } else {
            progressRingCircle.classList.remove('over-goal');
        }
    }

    // 更新百分比文本
    document.getElementById('progressPercent').textContent = Math.round(percentage) + '%';

    // 更新进度文本（考虑运动消耗）
    const remaining = goal - netCalories; // 目标 - (摄入 - 消耗)
    let progressText = '';

    if (remaining > 0) {
        progressText = `还可以摄入 ${remaining.toFixed(0)} 千卡`;
        if (totalBurned > 0) {
            progressText += ` (已消耗 ${totalBurned.toFixed(0)} 千卡)`;
        }
    } else if (remaining === 0) {
        progressText = '已达到目标！';
    } else {
        progressText = `已超出目标 ${Math.abs(remaining).toFixed(0)} 千卡`;
    }

    document.getElementById('progressText').textContent = progressText;
}

// ========== 7天趋势图表 ==========

let calorieChart = null; // 保存图表实例

// 初始化并渲染图表
function initChart() {
    const currentUser = auth.getCurrentUser();
    const recordsByDate = db.getRecordsForLastNDays(currentUser.id, 7);

    // 准备图表数据
    const dates = Object.keys(recordsByDate).sort();
    const labels = dates.map(date => {
        const d = new Date(date);
        return `${d.getMonth() + 1}/${d.getDate()}`;
    });

    const data = dates.map(date => {
        const records = recordsByDate[date];
        return db.calculateTotalCalories(records);
    });

    // 获取目标线
    const goal = db.getDailyGoal(currentUser.id);

    // 创建图表
    const ctx = document.getElementById('calorieChart').getContext('2d');

    // 如果已存在图表则销毁
    if (calorieChart) {
        calorieChart.destroy();
    }

    calorieChart = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [
                {
                    label: '每日摄入',
                    data: data,
                    backgroundColor: data.map(value =>
                        value > goal ? 'rgba(239, 68, 68, 0.7)' : 'rgba(120, 206, 222, 0.7)'
                    ),
                    borderColor: data.map(value =>
                        value > goal ? 'rgba(239, 68, 68, 1)' : 'rgba(120, 206, 222, 1)'
                    ),
                    borderWidth: 2,
                    borderRadius: 6,
                },
                {
                    label: '目标',
                    data: Array(dates.length).fill(goal),
                    type: 'line',
                    borderColor: 'rgba(178, 179, 229, 1)',
                    backgroundColor: 'rgba(91, 96, 235, 0.1)',
                    borderWidth: 2,
                    borderDash: [5, 5],
                    pointRadius: 0,
                    fill: false,
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    display: true,
                    position: 'top',
                    labels: {
                        font: {
                            size: 13,
                            family: "'Segoe UI', 'Roboto', sans-serif"
                        },
                        padding: 15,
                        usePointStyle: true,
                    }
                },
                tooltip: {
                    backgroundColor: 'rgba(0, 0, 0, 0.8)',
                    padding: 12,
                    titleFont: {
                        size: 14,
                    },
                    bodyFont: {
                        size: 13,
                    },
                    callbacks: {
                        label: function (context) {
                            let label = context.dataset.label || '';
                            if (label) {
                                label += ': ';
                            }
                            label += context.parsed.y + ' 千卡';
                            return label;
                        }
                    }
                }
            },
            scales: {
                y: {
                    beginAtZero: true,
                    ticks: {
                        callback: function (value) {
                            return value + ' 千卡';
                        },
                        font: {
                            size: 12
                        }
                    },
                    grid: {
                        color: 'rgba(0, 0, 0, 0.05)',
                    }
                },
                x: {
                    ticks: {
                        font: {
                            size: 12
                        }
                    },
                    grid: {
                        display: false
                    }
                }
            }
        }
    });
}

// ========== 拍照识别功能 ==========

let currentPhotoFile = null;
let currentPhotoData = null; // 保存照片的base64数据
let recognitionData = null;

// 打开拍照/相册选择面板
function openPhotoSheet() {
    const overlay = document.getElementById('photoSheetOverlay');
    overlay.classList.add('photosheet-show');
}

// 关闭选择面板
function closePhotoSheet() {
    const overlay = document.getElementById('photoSheetOverlay');
    overlay.classList.remove('photosheet-show');
}

// 拍照：拉起系统相机
function triggerCamera() {
    closePhotoSheet();
    // 等面板关闭动画结束再唤出相机，避免动画冲突
    setTimeout(() => {
        document.getElementById('cameraInput').click();
    }, 250);
}

// 从相册选取
function triggerAlbum() {
    closePhotoSheet();
    setTimeout(() => {
        document.getElementById('albumInput').click();
    }, 250);
}

// 处理照片选择（接入图片预处理管道）
async function handlePhotoSelect(event) {
    const file = event.target.files[0];
    if (!file) return;

    // 检查文件类型
    if (!file.type.startsWith('image/')) {
        showError('请选择图片文件');
        return;
    }

    currentPhotoFile = file;

    // ---- 先显示预览容器 + 加载状态 ----
    const photoPreview = document.getElementById('photoPreview');
    const photoPreviewContainer = document.getElementById('photoPreviewContainer');
    const loadingStatus = document.getElementById('photoLoadingStatus');
    const loadingText = loadingStatus.querySelector('.loading-text');
    const recognitionResult = document.getElementById('recognitionResult');

    photoPreviewContainer.style.display = 'block';
    recognitionResult.style.display = 'none';
    loadingStatus.style.display = 'block';
    loadingText.textContent = '正在压缩图片...';

    try {
        // ---- 管道：File → Canvas 压缩 → 标准化 Base64 ----
        const result = await ImagePreprocessor.preprocess(file);

        // 保存压缩后的 Base64（用于后续入库）
        currentPhotoData = result.base64;

        // 显示压缩后的预览图
        photoPreview.src = result.base64;

        // 日志：输出压缩统计（方便调试）
        if (result.wasCompressed) {
            console.log(
                `[App] 图片已压缩: ${result.width}x${result.height}, ` +
                `${ImagePreprocessor.formatSize(result.originalSize)} → ${ImagePreprocessor.formatSize(result.compressedSize)}`
            );
        } else {
            console.log('[App] 图片无需压缩，直接使用原图');
        }

        // ---- 进入 AI 识别阶段 ----
        loadingText.textContent = '正在分析...';
        startRecognition();

    } catch (err) {
        console.error('[App] 图片预处理失败:', err);
        loadingStatus.style.display = 'none';
        photoPreviewContainer.style.display = 'none';
        showError('图片处理失败：' + (err.message || '未知错误'));
        currentPhotoFile = null;
    }
}

// 移除照片
function removePhoto() {
    currentPhotoFile = null;
    currentPhotoData = null;
    recognitionData = null;

    document.getElementById('photoPreviewContainer').style.display = 'none';
    document.getElementById('photoLoadingStatus').style.display = 'none';
    document.getElementById('recognitionResult').style.display = 'none';
    document.getElementById('cameraInput').value = '';
    document.getElementById('albumInput').value = '';
}

// 开始识别（异步：先请求后端 /api/proxy/vision，失败降级 fetchMockData）
async function startRecognition() {
    const loadingStatus = document.getElementById('photoLoadingStatus');
    const loadingText = loadingStatus.querySelector('.loading-text');
    const recognitionResult = document.getElementById('recognitionResult');

    loadingStatus.style.display = 'block';
    recognitionResult.style.display = 'none';

    if (!currentPhotoData) {
        showError('没有可识别的图片');
        loadingStatus.style.display = 'none';
        return;
    }

    const pureBase64 = ApiClient.stripDataUrlPrefix(currentPhotoData);

    loadingText.textContent = 'AI 正在识别中...';

    let recognitionData = null;

    // ---- 第 1 步：请求后端 AI 代理 ----
    if (typeof ApiClient !== 'undefined' && ApiClient.proxyVision) {
        const result = await ApiClient.proxyVision(pureBase64);

        if (result.success) {
            recognitionData = result.data;
            console.log('[App] ✅ 后端识别成功:', recognitionData.name);
        } else {
            console.warn('[App] ⚠️ 后端识别失败:', result.error);
        }
    }

    // ---- 第 2 步：降级到本地 Mock 数据 ----
    if (!recognitionData) {
        console.warn('[App] 🔄 降级使用 Mock 数据');
        showError('AI 服务不可用，使用本地数据估算');
        loadingText.textContent = '使用本地数据估算中...';

        try {
            recognitionData = await MockData.fetchMockData(pureBase64);
        } catch (mockErr) {
            console.error('[App] Mock 数据也失败:', mockErr);
            // 最终兜底：同步获取
            recognitionData = MockData.getMockDataSync();
        }
    }

    loadingStatus.style.display = 'none';

    if (recognitionData) {
        handleRecognitionResult(recognitionData);
    } else {
        showError('识别失败，请重试');
    }
}

// ========== 批量记录：待确认列表 ==========

let pendingMealItems = []; // [{ name, calories, category, confidence, nutrition, photo, photoFull }, ...]

// 显示 AI 识别结果
async function handleRecognitionResult(data) {
    // 构建识别结果对象
    const pendingItem = {
        name: data.name,
        calories: data.calories,
        category: data.category,
        confidence: data.confidence,
        nutrition: null,
        photo: currentPhotoData,
        photoFull: currentPhotoData,
    };

    // 显示结果卡片
    document.getElementById('recognizedFood').textContent = data.name;

    const categoryBadge = document.getElementById('recognizedCategory');
    const categoryColors = {
        '主食': '#f59e0b', '肉类': '#ef4444', '蔬菜': '#22c55e',
        '水果': '#f97316', '饮料': '#3b82f6', '零食': '#a855f7',
        '汤品': '#06b6d4', '其他': '#6b7280',
    };
    categoryBadge.textContent = data.category;
    categoryBadge.style.cssText = `
        background: ${categoryColors[data.category] || '#6b7280'}18;
        color: ${categoryColors[data.category] || '#6b7280'};
        border: 1px solid ${categoryColors[data.category] || '#6b7280'}40;
    `;

    // 置信度
    const confidencePercent = Math.round(data.confidence * 100);
    const confidenceEl = document.getElementById('recognizedConfidence');
    confidenceEl.textContent = confidencePercent + '%';
    confidenceEl.style.color = confidencePercent >= 80 ? '#22c55e'
        : confidencePercent >= 60 ? '#f59e0b' : '#ef4444';

    document.getElementById('recognizedCalories').textContent =
        (data.calories > 0 ? data.calories + ' 千卡 (查询中...)' : '查询中...');
    document.getElementById('recognitionResult').style.display = 'block';

    // ---- 异步查询权威营养数据（失败不影响主流程） ----
    const nutritionLabel = document.getElementById('recognizedCalories');
    nutritionLabel.style.opacity = '0.6';

    let nutritionResult = { success: false };
    try {
        nutritionResult = await ApiClient.lookupNutrition(data.name);
    } catch (err) {
        console.warn('[App] 营养查询异常，使用 AI 估算值:', err.message);
    }
    nutritionLabel.style.opacity = '1';

    if (nutritionResult.success) {
        const nd = nutritionResult.data;

        // 仅当营养查询返回有效热量（>0）时才覆盖 AI 估算值，
        // 避免数据库查不到时把 AI 的合理估值清零
        if (nd.calories_per_100g > 0) {
            pendingItem.calories = nd.calories_per_100g;
            document.getElementById('recognizedCalories').textContent =
                nd.calories_per_100g + ' 千卡 / 100g';
        } else {
            // 保留 AI 估算，标记为估算值
            document.getElementById('recognizedCalories').textContent =
                (pendingItem.calories > 0 ? pendingItem.calories + ' 千卡 (估算)' : '—');
        }

        pendingItem.nutrition = {
            protein_g: nd.protein_g, carbs_g: nd.carbs_g,
            fat_g: nd.fat_g, fiber_g: nd.fiber_g,
            source: nd.source, match_quality: nd.match_quality, match_score: nd.match_score,
        };
        document.getElementById('recognizedCalories').title =
            `来源: ${nd.source} | ${nd.match_quality}(${Math.round(nd.match_score * 100)}%)`;

        const ce = document.getElementById('recognizedConfidence');
        ce.textContent = `P:${nd.protein_g}g C:${nd.carbs_g}g F:${nd.fat_g}g`;
        ce.style.color = 'var(--text-secondary)';
        ce.style.fontSize = '13px';
        ce.title = `蛋白质${nd.protein_g}g 碳水${nd.carbs_g}g 脂肪${nd.fat_g}g`;
    } else {
        pendingItem.nutrition = { protein_g: 0, carbs_g: 0, fat_g: 0, fiber_g: 0, source: null };
        document.getElementById('recognizedCalories').textContent =
            (data.calories > 0 ? data.calories + ' 千卡 (AI估算)' : '—');
    }

    // ---- 追加到待确认列表 ----
    addToPendingList(pendingItem);

    // 清理拍照状态，准备下一次
    currentPhotoData = null;
    currentPhotoFile = null;
    document.getElementById('photoPreview').src = '';
    document.getElementById('photoPreviewContainer').style.display = 'none';

    // 更新页面底部的批量确认区
    renderPendingSummary();
}

// ========== 待确认列表管理 ==========

/** 追加一项到待确认列表 */
function addToPendingList(item) {
    pendingMealItems.push(item);
    console.log('[App] 待确认列表:', pendingMealItems.length, '项');
}

/** 从待确认列表删除指定项 */
function removePendingItem(index) {
    if (index >= 0 && index < pendingMealItems.length) {
        const removed = pendingMealItems.splice(index, 1)[0];
        console.log('[App] 移除:', removed.name, '剩余:', pendingMealItems.length, '项');
        renderPendingSummary();

        // 全部删完 → 清空结果区
        if (pendingMealItems.length === 0) {
            document.getElementById('pendingSummary').style.display = 'none';
            document.getElementById('recognitionResult').style.display = 'none';
        }
    }
}

/** 继续添加：触发拍照流程 */
function continueAdding() {
    // 清空结果卡片，重新触发拍照
    document.getElementById('recognitionResult').style.display = 'none';
    document.getElementById('photoLoadingStatus').style.display = 'none';
    openPhotoSheet();
}

/** 一键保存：弹出餐次选择 */
function savePendingMeal() {
    if (pendingMealItems.length === 0) return;
    showMealTypeSheet();
}

/** 清空待确认列表（放弃所有） */
function cancelPendingMeal() {
    if (pendingMealItems.length === 0) return;
    if (!confirm('确定要放弃这 ' + pendingMealItems.length + ' 道菜吗？')) return;

    pendingMealItems = [];
    document.getElementById('pendingSummary').style.display = 'none';
    document.getElementById('recognitionResult').style.display = 'none';
    document.getElementById('photoLoadingStatus').style.display = 'none';
    document.getElementById('photoPreviewContainer').style.display = 'none';
    removePhoto();
}

// ========== 批量确认区渲染 ==========

/** 渲染页面底部的批量确认汇总条 */
function renderPendingSummary() {
    const count = pendingMealItems.length;
    if (count === 0) return;

    const summary = document.getElementById('pendingSummary');
    const listEl = document.getElementById('pendingItemList');
    const countEl = document.getElementById('pendingCount');
    const totalEl = document.getElementById('pendingTotalCal');

    // 计算汇总
    let totalCal = 0, totalP = 0, totalC = 0, totalF = 0;
    pendingMealItems.forEach(item => {
        totalCal += item.calories || 0;
        totalP += item.nutrition?.protein_g || 0;
        totalC += item.nutrition?.carbs_g || 0;
        totalF += item.nutrition?.fat_g || 0;
    });

    countEl.textContent = count;
    totalEl.textContent = Math.round(totalCal);

    // 渲染单项列表
    listEl.innerHTML = pendingMealItems.map((item, i) => `
        <div class="pending-item">
            <span class="pending-item-index">${i + 1}</span>
            <span class="pending-item-name">${item.name}</span>
            <span class="pending-item-cal">${Math.round(item.calories)} kcal</span>
            <button type="button" class="pending-item-remove" onclick="removePendingItem(${i})" title="移除">✕</button>
        </div>
    `).join('');

    // 更新营养汇总
    document.getElementById('pendingTotalMacros').textContent =
        `P:${Math.round(totalP)}g C:${Math.round(totalC)}g F:${Math.round(totalF)}g`;

    // 更新"一键保存"按钮文字
    const saveBtn = document.querySelector('.result-actions .btn-primary');
    if (saveBtn) {
        saveBtn.textContent = count > 1 ? `一键保存 · ${count} 道菜` : '一键保存';
    }
    const pendingSaveBtn = document.querySelector('#pendingSummary .btn-primary strong');
    if (pendingSaveBtn) {
        pendingSaveBtn.textContent = count + ' 道菜';
    }

    summary.style.display = 'block';
}

// ========== 餐次选择面板 ==========

/** 根据当前时间猜测餐次（默认选中项） */
function guessMealType() {
    const hour = new Date().getHours();
    if (hour >= 6 && hour < 10) return 'breakfast';
    if (hour >= 10 && hour < 14) return 'lunch';
    if (hour >= 14 && hour < 17) return 'snack';
    if (hour >= 17 && hour < 21) return 'dinner';
    return 'snack';
}

function showMealTypeSheet() {
    const overlay = document.getElementById('mealTypeSheetOverlay');
    if (!overlay) return;

    const guessed = guessMealType();
    document.querySelectorAll('.mealtype-option').forEach(btn => {
        btn.classList.toggle('mealtype-option--active', btn.getAttribute('onclick').includes(guessed));
    });

    overlay.classList.add('photosheet-show');
}

function closeMealTypeSheet() {
    const overlay = document.getElementById('mealTypeSheetOverlay');
    if (overlay) overlay.classList.remove('photosheet-show');
}

/** 用户选择餐次 → 批量保存 */
function selectMealType(mealType) {
    closeMealTypeSheet();

    if (pendingMealItems.length === 0) return;

    // 延迟等面板动画结束
    setTimeout(() => {
        saveBatchMeal(mealType);
    }, 250);
}

/** 批量保存：将所有待确认项合并为一条餐食记录 */
function saveBatchMeal(mealType) {
    if (pendingMealItems.length === 0) return;

    const currentUser = auth.getCurrentUser();
    const items = pendingMealItems.map(item => ({
        foodName: item.name,
        calories: item.calories,
        protein_g: item.nutrition?.protein_g || 0,
        carbs_g: item.nutrition?.carbs_g || 0,
        fat_g: item.nutrition?.fat_g || 0,
        fiber_g: item.nutrition?.fiber_g || 0,
        category: item.category,
        confidence: item.confidence,
        photo: item.photo,
        photoFull: item.photoFull,
    }));

    const result = db.saveBatchMeal(currentUser.id, items, mealType);

    if (result.success) {
        const mealNames = { breakfast: '早餐', lunch: '午餐', dinner: '晚餐', snack: '加餐' };
        const names = items.map(i => i.foodName).join('、');
        const totalCal = result.record.calories;
        console.log('[App] ✅ 批量保存成功:', mealNames[mealType], '|', names, '| 共', totalCal, 'kcal | recordId:', result.record.id);

        // 清空待确认列表
        pendingMealItems = [];
        document.getElementById('pendingSummary').style.display = 'none';
        document.getElementById('recognitionResult').style.display = 'none';
        document.getElementById('photoPreviewContainer').style.display = 'none';
        removePhoto();

        // 刷新 UI
        refreshTodayUI();
        showSuccess('已保存 ' + items.length + ' 道菜到' + mealNames[mealType] + '，共 ' + totalCal + ' 千卡');
    } else {
        showError('保存失败');
    }
}

/** 确认添加按钮（保留兼容：如待确认列表有内容则引导保存） */
function confirmAddRecord() {
    if (pendingMealItems.length === 0) return;

    // 引导用户通过餐次面板保存
    showMealTypeSheet();
}

/** 手动调整：填充表单供用户修改（单条模式兼容） */
function fillFormForEdit() {
    if (pendingMealItems.length === 0) return;

    // 将最后一项填充到表单
    const last = pendingMealItems[pendingMealItems.length - 1];
    document.getElementById('foodName').value = last.name;
    document.getElementById('calories').value = Math.round(last.calories);
    document.getElementById('portion').value = '100g';
    document.getElementById('mealType').value = guessMealType();

    showSuccess('已填入表单：' + last.name);

    document.getElementById('addFoodForm').scrollIntoView({
        behavior: 'smooth', block: 'start'
    });
}

/** 统一刷新今日界面 */
function refreshTodayUI() {
    const currentUser = auth.getCurrentUser();
    if (!currentUser) {
        console.error('[App] refreshTodayUI: 未登录，无法刷新');
        return;
    }

    const today = db.getTodayDate();
    const records = db.getFoodRecordsByDate(currentUser.id, today);

    console.log('[App] 📊 刷新今日 UI:', today, records.length, '条记录,',
        db.calculateTotalCalories(records), '千卡');

    displayFoodRecords(records);
    updateTotalCalories(records);
    updateProgress(records);

    if (typeof initChart === 'function') {
        initChart();
    }

    // 静默备份到服务端（失败不阻塞 UI）
    autoSyncToBackup(records, today);
}

/** 静默将当天记录同步到后端备份（失败不影响用户体验） */
function autoSyncToBackup(records, date) {
    if (!records || records.length === 0) return;
    if (typeof ApiClient === 'undefined' || !ApiClient.syncRecords) return;

    // 延迟 2 秒执行，避免和保存操作争抢资源
    setTimeout(() => {
        ApiClient.syncRecords(records, date).then(result => {
            if (result.success) {
                console.log('[App] 🔄 备份同步完成:', result.total_count, '条');
            } else {
                console.warn('[App] ⚠️ 备份同步失败:', result.error);
            }
        });
    }, 2000);
}

// ========== 旧函数已移除 ==========
// fallbackMockRecognition() 硬编码数据已迁移至 js/mockData.js 的 fetchMockData()

// ========== ES Module → window 桥接（供 HTML inline onclick 使用） ==========
// ESM 模块作用域不会自动暴露到全局，此处显式挂载到 window
window.handleAddFood = handleAddFood;
window.handleDeleteRecord = handleDeleteRecord;
window.handlePhotoSelect = handlePhotoSelect;
window.handleLogout = handleLogout;
window.showError = showError;
window.showSuccess = showSuccess;
window.loadDailyGoal = loadDailyGoal;
window.showGoalEditor = showGoalEditor;
window.cancelGoalEdit = cancelGoalEdit;
window.saveGoal = saveGoal;
window.triggerCamera = triggerCamera;
window.triggerAlbum = triggerAlbum;
window.openPhotoSheet = openPhotoSheet;
window.closePhotoSheet = closePhotoSheet;
window.removePhoto = removePhoto;
window.startRecognition = startRecognition;
window.handleRecognitionResult = handleRecognitionResult;
window.confirmAddRecord = confirmAddRecord;
window.fillFormForEdit = fillFormForEdit;
window.toggleMealExpand = toggleMealExpand;

// 批量模式
window.addToPendingList = addToPendingList;
window.removePendingItem = removePendingItem;
window.continueAdding = continueAdding;
window.savePendingMeal = savePendingMeal;
window.cancelPendingMeal = cancelPendingMeal;
window.showMealTypeSheet = showMealTypeSheet;
window.closeMealTypeSheet = closeMealTypeSheet;
window.selectMealType = selectMealType;
window.renderPendingSummary = renderPendingSummary;

// 刷新
window.refreshTodayUI = refreshTodayUI;
window.displayFoodRecords = displayFoodRecords;
window.updateTotalCalories = updateTotalCalories;
window.updateProgress = updateProgress;
window.initChart = initChart;

// 导出常用全局供调试
window.db = db;
window.auth = auth;
window.ImagePreprocessor = ImagePreprocessor;
window.ApiClient = ApiClient;
window.MockData = MockData;

