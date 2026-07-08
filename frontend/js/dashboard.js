// 总览页面逻辑
import { db } from './database.js';
import { auth } from './auth.js';

// 页面加载时初始化
window.addEventListener('DOMContentLoaded', () => {
    // 检查登录状态
    if (!auth.requireLogin()) {
        return;
    }

    // 初始化页面
    initDashboard();

    // 等待 Chart.js 加载完成后初始化图表
    if (typeof Chart !== 'undefined') {
        initTrendChart();
    } else {
        window.addEventListener('load', initTrendChart);
    }
});

// 初始化总览页面
function initDashboard() {
    const currentUser = auth.getCurrentUser();

    // 显示用户名
    document.getElementById('userDisplay').textContent = `你好，${currentUser.username}`;

    // 设置今天的日期
    setTodayDate();

    // 加载今日数据
    loadTodayData();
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
}

// 加载今日数据
function loadTodayData() {
    const currentUser = auth.getCurrentUser();
    const today = db.getTodayDate();

    // 获取今日饮食和运动记录
    const foodRecords = db.getFoodRecordsByDate(currentUser.id, today);
    const exerciseRecords = db.getExerciseRecordsByDate(currentUser.id, today);

    // 计算摄入和消耗
    const totalIntake = db.calculateTotalCalories(foodRecords);
    const totalBurned = db.calculateTotalBurned(exerciseRecords);
    const netCalories = totalIntake - totalBurned;

    // 更新三大指标
    updateMetrics(totalIntake, totalBurned, netCalories);

    // 更新目标进度
    updateGoalProgress(totalIntake, currentUser.id);

    // 更新今日摘要
    updateTodaySummary(foodRecords, exerciseRecords);
}

// 更新三大指标
function updateMetrics(intake, burned, net) {
    // 更新摄入
    document.getElementById('totalIntake').textContent = intake.toFixed(0);

    // 更新消耗
    document.getElementById('totalBurned').textContent = burned.toFixed(0);

    // 更新净卡路里
    document.getElementById('netCalories').textContent = Math.abs(net).toFixed(0);

    // 更新净卡路里的状态和样式
    const netCard = document.querySelector('.metric-net');
    const netStatus = document.getElementById('netStatus');

    if (net > 0) {
        // 正值：摄入大于消耗（热量盈余）
        netCard.classList.add('positive');
        netCard.classList.remove('negative');
        netStatus.textContent = '热量盈余';
        netStatus.style.color = '#ef4444';
    } else if (net < 0) {
        // 负值：消耗大于摄入（热量亏损）
        netCard.classList.add('negative');
        netCard.classList.remove('positive');
        netStatus.textContent = '热量亏损';
        netStatus.style.color = '#78cede';
    } else {
        // 零：平衡
        netCard.classList.remove('positive', 'negative');
        netStatus.textContent = '热量平衡';
        netStatus.style.color = '#6b7280';
    }
}

// 更新目标进度
function updateGoalProgress(totalIntake, userId) {
    const goal = db.getDailyGoal(userId);

    // 更新目标显示
    document.getElementById('calorieGoal').textContent = goal + ' 千卡';

    // 计算进度
    const percentage = (totalIntake / goal) * 100;
    const displayPercentage = Math.min(percentage, 100);

    // 更新进度条
    const progressBar = document.getElementById('goalProgressBar');
    progressBar.style.width = displayPercentage + '%';

    // 根据是否超标设置颜色
    if (percentage > 100) {
        progressBar.classList.add('over-goal');
    } else {
        progressBar.classList.remove('over-goal');
    }

    // 更新进度文本
    const remaining = goal - totalIntake;
    let progressText = '';

    if (remaining > 0) {
        progressText = `还可以摄入 ${remaining.toFixed(0)} 千卡`;
    } else if (remaining === 0) {
        progressText = '已达到目标！';
    } else {
        progressText = `已超出目标 ${Math.abs(remaining).toFixed(0)} 千卡`;
    }

    document.getElementById('goalProgressText').textContent = progressText;
    document.getElementById('goalProgressPercent').textContent = Math.round(percentage) + '%';
}

// 更新今日摘要
function updateTodaySummary(foodRecords, exerciseRecords) {
    // 饮食摘要
    const foodSummary = document.getElementById('foodSummary');
    if (foodRecords.length === 0) {
        foodSummary.innerHTML = '<p class="empty-text">今天还没有饮食记录</p>';
    } else {
        let foodHtml = '';
        // 只显示前5条
        const displayRecords = foodRecords.slice(0, 5);
        displayRecords.forEach(record => {
            foodHtml += `
                <div class="summary-item">
                    <span class="summary-name">${record.foodName}</span>
                    <span class="summary-calories">${record.calories} 千卡</span>
                </div>
            `;
        });

        if (foodRecords.length > 5) {
            foodHtml += `<p class="empty-text" style="padding: 8px 0;">还有 ${foodRecords.length - 5} 条记录...</p>`;
        }

        foodSummary.innerHTML = foodHtml;
    }

    // 运动摘要
    const exerciseSummary = document.getElementById('exerciseSummary');
    if (exerciseRecords.length === 0) {
        exerciseSummary.innerHTML = '<p class="empty-text">今天还没有运动记录</p>';
    } else {
        let exerciseHtml = '';
        // 只显示前5条
        const displayRecords = exerciseRecords.slice(0, 5);
        displayRecords.forEach(record => {
            exerciseHtml += `
                <div class="summary-item">
                    <span class="summary-name">${record.exerciseName} (${record.duration}分钟)</span>
                    <span class="summary-calories">${record.caloriesBurned} 千卡</span>
                </div>
            `;
        });

        if (exerciseRecords.length > 5) {
            exerciseHtml += `<p class="empty-text" style="padding: 8px 0;">还有 ${exerciseRecords.length - 5} 条记录...</p>`;
        }

        exerciseSummary.innerHTML = exerciseHtml;
    }
}

// 处理退出登录
function handleLogout() {
    if (confirm('确定要退出登录吗？')) {
        auth.logout();
    }
}

// ========== 7天趋势对比图表 ==========

let trendChart = null; // 保存图表实例

// 初始化并渲染趋势对比图表
function initTrendChart() {
    const currentUser = auth.getCurrentUser();

    // 获取7天的饮食和运动数据
    const foodRecordsByDate = db.getRecordsForLastNDays(currentUser.id, 7);
    const exerciseRecordsByDate = db.getExerciseRecordsForLastNDays(currentUser.id, 7);

    // 准备图表数据
    const dates = Object.keys(foodRecordsByDate).sort();
    const labels = dates.map(date => {
        const d = new Date(date);
        return `${d.getMonth() + 1}/${d.getDate()}`;
    });

    // 计算每天的摄入和消耗
    const intakeData = dates.map(date => {
        const records = foodRecordsByDate[date];
        return db.calculateTotalCalories(records);
    });

    const burnedData = dates.map(date => {
        const records = exerciseRecordsByDate[date];
        return db.calculateTotalBurned(records);
    });

    // 计算每天的净卡路里
    const netData = dates.map((date, index) => {
        return intakeData[index] - burnedData[index];
    });

    // 创建图表
    const ctx = document.getElementById('trendChart').getContext('2d');

    // 如果已存在图表则销毁
    if (trendChart) {
        trendChart.destroy();
    }

    trendChart = new Chart(ctx, {
        type: 'line',
        data: {
            labels: labels,
            datasets: [
                {
                    label: '摄入',
                    data: intakeData,
                    borderColor: '#78cede',
                    backgroundColor: 'rgba(120, 206, 222, 0.1)',
                    borderWidth: 2,
                    fill: true,
                    tension: 0.4,
                },
                {
                    label: '消耗',
                    data: burnedData,
                    borderColor: '#bde4f4',
                    backgroundColor: 'rgba(189, 228, 244, 0.1)',
                    borderWidth: 2,
                    fill: true,
                    tension: 0.4,
                },
                {
                    label: '净卡路里',
                    data: netData,
                    borderColor: '#f59e0b',
                    backgroundColor: 'rgba(245, 158, 11, 0.1)',
                    borderWidth: 3,
                    fill: false,
                    tension: 0.4,
                    borderDash: [5, 5],
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: {
                mode: 'index',
                intersect: false,
            },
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
                            label += context.parsed.y.toFixed(0) + ' 千卡';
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
window.db = db;
window.auth = auth;
