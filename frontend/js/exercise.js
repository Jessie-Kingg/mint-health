// 运动记录页面逻辑
import { db } from './database.js';
import { auth } from './auth.js';

// 页面加载时初始化
window.addEventListener('DOMContentLoaded', () => {
    // 检查登录状态
    if (!auth.requireLogin()) {
        return;
    }

    // 初始化页面
    initExercisePage();

    // 等待 Chart.js 加载完成后初始化图表
    if (typeof Chart !== 'undefined') {
        initExerciseChart();
    } else {
        window.addEventListener('load', initExerciseChart);
    }
});

// 初始化运动页面
function initExercisePage() {
    const currentUser = auth.getCurrentUser();

    // 显示用户名
    document.getElementById('userDisplay').textContent = `你好，${currentUser.username}`;

    // 设置今天的日期
    setTodayDate();

    // 加载今日记录
    loadTodayExerciseRecords();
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
    document.getElementById('exerciseDate').value = db.getTodayDate();
    document.getElementById('exerciseTime').value = db.getCurrentTime();
}

// 加载今日运动记录
function loadTodayExerciseRecords() {
    const currentUser = auth.getCurrentUser();
    const today = db.getTodayDate();
    const records = db.getExerciseRecordsByDate(currentUser.id, today);

    displayExerciseRecords(records);
    updateTotalBurned(records);
}

// 显示运动记录
function displayExerciseRecords(records) {
    const exerciseList = document.getElementById('exerciseList');

    if (records.length === 0) {
        exerciseList.innerHTML = '<p class="empty-message">今天还没有运动记录，开始打卡吧！</p>';
        return;
    }

    let html = '';

    records.forEach(record => {
        html += createExerciseRecordHTML(record);
    });

    exerciseList.innerHTML = html;
}

// 创建单条运动记录的 HTML
function createExerciseRecordHTML(record) {
    const intensityMap = {
        low: '轻度',
        medium: '中度',
        high: '高强度'
    };

    const intensityColors = {
        low: '#78cede',
        medium: '#f59e0b',
        high: '#ef4444'
    };

    return `
    <div class="food-item exercise-item" data-id="${record.id}">
      <div class="food-info">
        <div class="food-name">${record.exerciseName}</div>
        <div class="food-details">
          <span>${record.duration} 分钟</span>
          <span class="separator">•</span>
          <span style="color: ${intensityColors[record.intensity]}">${intensityMap[record.intensity]}</span>
          <span class="separator">•</span>
          <span>${record.time}</span>
          ${record.notes ? `<span class="separator">•</span><span>${record.notes}</span>` : ''}
        </div>
      </div>
      <div class="food-calories">
        <span class="calories-value">${record.caloriesBurned}</span>
        <span class="calories-unit">千卡</span>
      </div>
      <button class="btn-delete" onclick="handleDeleteExercise('${record.id}')" title="删除">
        🗑️
      </button>
    </div>
  `;
}

// 更新总消耗（包含圆形进度环动画）
function updateTotalBurned(records) {
    const total = db.calculateTotalBurned(records);
    document.getElementById('totalBurned').textContent = total.toFixed(0);

    // 更新圆形进度环（假设目标是每天消耗500千卡）
    const dailyGoal = 500;
    const percentage = (total / dailyGoal) * 100;

    const exerciseRing = document.getElementById('exerciseProgressRing');
    if (exerciseRing) {
        const circumference = 2 * Math.PI * 85;
        const offset = circumference - (Math.min(percentage, 100) / 100) * circumference;
        exerciseRing.style.strokeDashoffset = offset;
    }
}

// 处理添加运动记录
function handleAddExercise(event) {
    event.preventDefault();

    const currentUser = auth.getCurrentUser();

    const exerciseData = {
        exerciseName: document.getElementById('exerciseName').value,
        duration: document.getElementById('duration').value,
        caloriesBurned: document.getElementById('caloriesBurned').value,
        intensity: document.getElementById('intensity').value,
        notes: document.getElementById('notes').value.trim(),
        date: document.getElementById('exerciseDate').value,
        time: document.getElementById('exerciseTime').value
    };

    // 添加到数据库
    const result = db.addExerciseRecord(currentUser.id, exerciseData);

    if (result.success) {
        // 显示成功提示
        showSuccess('添加成功！');

        // 清空表单
        document.getElementById('addExerciseForm').reset();

        // 重新设置默认值
        document.getElementById('exerciseDate').value = db.getTodayDate();
        document.getElementById('exerciseTime').value = db.getCurrentTime();
        document.getElementById('intensity').value = 'medium';

        // 重新加载记录
        loadTodayExerciseRecords();

        // 更新图表
        if (typeof initExerciseChart === 'function') {
            initExerciseChart();
        }
    } else {
        showError(result.message);
    }
}

// 处理删除运动记录
function handleDeleteExercise(recordId) {
    if (confirm('确定要删除这条记录吗？')) {
        const result = db.deleteExerciseRecord(recordId);

        if (result.success) {
            showSuccess('删除成功！');
            loadTodayExerciseRecords();

            // 更新图表
            if (typeof initExerciseChart === 'function') {
                initExerciseChart();
            }
        } else {
            showError('删除失败');
        }
    }
}

// 处理退出登录
function handleLogout() {
    if (confirm('确定要退出登录吗？')) {
        auth.logout();
    }
}

// 显示错误信息
function showError(message) {
    const errorDiv = document.getElementById('addExerciseError');
    const successDiv = document.getElementById('addExerciseSuccess');

    errorDiv.textContent = message;
    successDiv.textContent = '';

    setTimeout(() => {
        errorDiv.textContent = '';
    }, 3000);
}

// 显示成功信息
function showSuccess(message) {
    const errorDiv = document.getElementById('addExerciseError');
    const successDiv = document.getElementById('addExerciseSuccess');

    successDiv.textContent = message;
    errorDiv.textContent = '';

    setTimeout(() => {
        successDiv.textContent = '';
    }, 3000);
}

// ========== 7天运动趋势图表 ==========

let exerciseChart = null; // 保存图表实例

// 初始化并渲染图表
function initExerciseChart() {
    const currentUser = auth.getCurrentUser();
    const recordsByDate = db.getExerciseRecordsForLastNDays(currentUser.id, 7);

    // 准备图表数据
    const dates = Object.keys(recordsByDate).sort();
    const labels = dates.map(date => {
        const d = new Date(date);
        return `${d.getMonth() + 1}/${d.getDate()}`;
    });

    const data = dates.map(date => {
        const records = recordsByDate[date];
        return db.calculateTotalBurned(records);
    });

    // 创建图表
    const ctx = document.getElementById('exerciseChart').getContext('2d');

    // 如果已存在图表则销毁
    if (exerciseChart) {
        exerciseChart.destroy();
    }

    exerciseChart = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [
                {
                    label: '每日消耗',
                    data: data,
                    backgroundColor: 'rgba(189, 228, 244, 0.7)',
                    borderColor: 'rgba(189, 228, 244, 1)',
                    borderWidth: 2,
                    borderRadius: 6,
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

// ES Module → window 桥接（供 HTML inline onclick 使用）
window.handleLogout = handleLogout;
window.handleAddExercise = handleAddExercise;
window.handleDeleteExercise = handleDeleteExercise;
window.db = db;
window.auth = auth;
