// 数据管理工具 - 使用 localStorage 存储数据

export class Database {
    constructor() {
        this.USERS_KEY = 'mint_health_users';
        this.CURRENT_USER_KEY = 'mint_health_current_user';
        this.FOOD_RECORDS_KEY = 'mint_health_food_records';
        this.EXERCISE_RECORDS_KEY = 'mint_health_exercise_records';
        this.THUMBNAIL_PREFIX = 'mint_thumb_'; // 缩略图独立存储前缀
        this.init();
    }

    // 初始化数据库
    init() {
        if (!localStorage.getItem(this.USERS_KEY)) {
            localStorage.setItem(this.USERS_KEY, JSON.stringify([]));
        }
        if (!localStorage.getItem(this.FOOD_RECORDS_KEY)) {
            localStorage.setItem(this.FOOD_RECORDS_KEY, JSON.stringify([]));
        }
        if (!localStorage.getItem(this.EXERCISE_RECORDS_KEY)) {
            localStorage.setItem(this.EXERCISE_RECORDS_KEY, JSON.stringify([]));
        }
        // 迁移旧记录：补全缺失的营养字段
        this._migrateRecords();
    }

    // ========== 用户相关操作 ==========

    // 获取所有用户
    getUsers() {
        const users = localStorage.getItem(this.USERS_KEY);
        return JSON.parse(users) || [];
    }

    // 添加新用户
    addUser(username, password) {
        const users = this.getUsers();

        // 检查用户名是否已存在
        if (users.some(u => u.username === username)) {
            return { success: false, message: '用户名已存在' };
        }

        const newUser = {
            id: 'user_' + Date.now(),
            username: username,
            password: this.simpleHash(password), // 简单加密
            createdAt: new Date().toISOString()
        };

        users.push(newUser);
        localStorage.setItem(this.USERS_KEY, JSON.stringify(users));

        return { success: true, user: newUser };
    }

    // 验证用户登录
    validateUser(username, password) {
        const users = this.getUsers();
        const user = users.find(u =>
            u.username === username &&
            u.password === this.simpleHash(password)
        );

        if (user) {
            return { success: true, user: user };
        } else {
            return { success: false, message: '用户名或密码错误' };
        }
    }

    // 设置当前登录用户
    setCurrentUser(userId) {
        localStorage.setItem(this.CURRENT_USER_KEY, userId);
    }

    // 获取当前登录用户
    getCurrentUser() {
        const userId = localStorage.getItem(this.CURRENT_USER_KEY);
        if (!userId) return null;

        const users = this.getUsers();
        return users.find(u => u.id === userId) || null;
    }

    // 退出登录
    logout() {
        localStorage.removeItem(this.CURRENT_USER_KEY);
    }

    // ========== 饮食记录相关操作 ==========

    // 获取所有饮食记录
    getAllFoodRecords() {
        const records = localStorage.getItem(this.FOOD_RECORDS_KEY);
        return JSON.parse(records) || [];
    }

    // 获取当前用户的饮食记录
    getFoodRecords(userId) {
        const allRecords = this.getAllFoodRecords();
        return allRecords.filter(r => r.userId === userId);
    }

    // 获取指定日期的饮食记录
    getFoodRecordsByDate(userId, date) {
        const records = this.getFoodRecords(userId);
        return records.filter(r => r.date === date);
    }

    // 添加饮食记录（完整版：含营养成分 + 缩略图）
    addFoodRecord(userId, foodData) {
        const allRecords = this.getAllFoodRecords();
        const timestamp = Date.now();

        // 生成缩略图（如果提供了图片）
        const thumbnail = foodData.photo
            ? this._storeThumbnail(foodData.photo, timestamp)
            : null;

        const newRecord = {
            id: 'record_' + timestamp,
            userId: userId,
            foodName: foodData.foodName,
            calories: parseFloat(foodData.calories) || 0,
            portion: foodData.portion || '1份',
            mealType: foodData.mealType || 'snack',
            date: foodData.date || this.getTodayDate(),
            time: foodData.time || this.getCurrentTime(),
            // 照片（存储缩略图引用，原图存独立 key 节省列表加载开销）
            photo: thumbnail || foodData.photo || null,
            photoFull: foodData.photo || null,
            // 营养成分（每100g）
            protein_g: parseFloat(foodData.protein_g) || 0,
            carbs_g: parseFloat(foodData.carbs_g) || 0,
            fat_g: parseFloat(foodData.fat_g) || 0,
            fiber_g: parseFloat(foodData.fiber_g) || 0,
            // AI 识别元数据
            category: foodData.category || '其他',
            confidence: parseFloat(foodData.confidence) || 0,
            nutritionSource: foodData.nutritionSource || null,
            // 时间戳
            createdAt: new Date(timestamp).toISOString(),
            updatedAt: new Date(timestamp).toISOString(),
        };

        allRecords.push(newRecord);
        localStorage.setItem(this.FOOD_RECORDS_KEY, JSON.stringify(allRecords));

        return { success: true, record: newRecord };
    }

    /**
     * 添加聚合餐食记录（批量模式：多道菜合并为一条记录）
     *
     * @param {string} userId
     * @param {Object} mealData
     * @param {Array} mealData.items — [{ foodName, calories, protein_g, carbs_g, fat_g, category, confidence, photo, photoFull }, ...]
     * @param {string} mealData.mealType — 'breakfast'|'lunch'|'dinner'|'snack'
     * @param {string} [mealData.date]
     * @param {string} [mealData.time]
     * @returns {{ success, record }}
     */
    addMealRecord(userId, mealData) {
        const allRecords = this.getAllFoodRecords();
        const timestamp = Date.now();
        const items = mealData.items || [];

        // 聚合计：总热量 + 总营养
        let totalCalories = 0, totalProtein = 0, totalCarbs = 0, totalFat = 0, totalFiber = 0;
        let avgConfidence = 0;
        const categories = [];
        const itemNames = [];

        items.forEach((item, i) => {
            totalCalories += parseFloat(item.calories) || 0;
            totalProtein  += parseFloat(item.protein_g) || 0;
            totalCarbs    += parseFloat(item.carbs_g) || 0;
            totalFat      += parseFloat(item.fat_g) || 0;
            totalFiber    += parseFloat(item.fiber_g) || 0;
            avgConfidence += parseFloat(item.confidence) || 0;
            if (item.category) categories.push(item.category);
            if (item.foodName) itemNames.push(item.foodName);

            // 每项生成缩略图
            if (item.photo && !item.photoThumb) {
                item.photoThumb = this._storeThumbnail(item.photo, timestamp + i);
            }
        });

        avgConfidence = items.length > 0 ? avgConfidence / items.length : 0;

        // 自动生成餐名："宫保鸡丁+米饭+...  等3道"
        const count = items.length;
        const previewNames = itemNames.slice(0, 3).join('+');
        const mealName = count <= 3
            ? previewNames
            : previewNames + ' 等' + count + '道';

        // 取第一个项目的缩略图作为餐食封面
        const coverPhoto = items[0]?.photoThumb || items[0]?.photo || null;

        const newRecord = {
            id: 'meal_' + timestamp,
            userId: userId,
            recordType: 'meal',        // ★ 标记为聚合餐食
            foodName: mealName,
            calories: Math.round(totalCalories),
            portion: count + '道菜',
            mealType: mealData.mealType || 'snack',
            date: mealData.date || this.getTodayDate(),
            time: mealData.time || this.getCurrentTime(),
            // 聚合营养
            protein_g: Math.round(totalProtein * 10) / 10,
            carbs_g: Math.round(totalCarbs * 10) / 10,
            fat_g: Math.round(totalFat * 10) / 10,
            fiber_g: Math.round(totalFiber * 10) / 10,
            // 封面
            photo: coverPhoto,
            photoFull: items[0]?.photoFull || items[0]?.photo || null,
            // 合并类别
            category: categories.length > 0 ? [...new Set(categories)].join('+') : '其他',
            confidence: Math.round(avgConfidence * 100) / 100,
            nutritionSource: null,
            // ★ 嵌套菜品列表
            items: items.map((item, i) => ({
                id: 'item_' + timestamp + '_' + i,
                foodName: item.foodName || item.name,
                calories: parseFloat(item.calories) || 0,
                protein_g: parseFloat(item.protein_g) || 0,
                carbs_g: parseFloat(item.carbs_g) || 0,
                fat_g: parseFloat(item.fat_g) || 0,
                fiber_g: parseFloat(item.fiber_g) || 0,
                category: item.category || '其他',
                confidence: parseFloat(item.confidence) || 0,
                photo: item.photoThumb || item.photo || null,
                photoFull: item.photoFull || item.photo || null,
            })),
            createdAt: new Date(timestamp).toISOString(),
            updatedAt: new Date(timestamp).toISOString(),
        };

        allRecords.push(newRecord);
        localStorage.setItem(this.FOOD_RECORDS_KEY, JSON.stringify(allRecords));

        return { success: true, record: newRecord };
    }

    /**
     * 一键保存：从待确认列表创建餐食记录
     */
    saveBatchMeal(userId, items, mealType) {
        return this.addMealRecord(userId, {
            items: items,
            mealType: mealType,
            date: this.getTodayDate(),
            time: this.getCurrentTime(),
        });
    }

    /**
     * 生成并存储缩略图（200px 宽，独立存储避免主表过大）
     * @param {string} base64 — 原始 Data URL
     * @param {number} timestamp — 记录时间戳
     * @returns {string} 缩略图存储 key
     */
    _storeThumbnail(base64, timestamp) {
        try {
            const thumbKey = this.THUMBNAIL_PREFIX + timestamp;
            // 如果图片已经压缩过（来自 ImagePreprocessor），直接使用
            // 否则快速缩放到 200px
            if (base64.length < 10000) {
                // 已经很小，直接存
                localStorage.setItem(thumbKey, base64);
                return thumbKey;
            }
            // 大图：异步生成缩略图，先存原图引用
            this._generateThumbnailAsync(base64, thumbKey);
            return thumbKey;
        } catch (e) {
            console.warn('[DB] 缩略图存储失败:', e);
            return null;
        }
    }

    /**
     * 异步生成缩略图（200px 宽 Canvas 压缩）
     */
    _generateThumbnailAsync(base64, thumbKey) {
        const img = new Image();
        img.onload = () => {
            const maxW = 200;
            const ratio = Math.min(maxW / img.naturalWidth, 1);
            const w = Math.round(img.naturalWidth * ratio);
            const h = Math.round(img.naturalHeight * ratio);

            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, w, h);

            const thumb = canvas.toDataURL('image/jpeg', 0.7);
            try {
                localStorage.setItem(thumbKey, thumb);
            } catch (e) {
                // localStorage 满了，存原图引用
                console.warn('[DB] 缩略图存储空间不足');
            }
        };
        img.onerror = () => {
            console.warn('[DB] 缩略图生成失败');
        };
        img.src = base64;
    }

    /**
     * 获取缩略图
     * @param {string} key — 缩略图存储 key
     * @returns {string|null} Base64 Data URL
     */
    getThumbnail(key) {
        if (!key) return null;
        // 如果已经是 Data URL（旧格式），直接返回
        if (key.startsWith('data:')) return key;
        // 从独立存储读取
        return localStorage.getItem(key) || null;
    }

    /**
     * 一键保存识别结果（AI 识别后直接入库）
     * @returns {object} { success, record }
     */
    saveRecognitionResult(userId, recognitionData, photoBase64) {
        return this.addFoodRecord(userId, {
            foodName: recognitionData.name,
            calories: recognitionData.calories,
            portion: '1份',
            mealType: recognitionData.mealType || 'snack',
            date: this.getTodayDate(),
            time: this.getCurrentTime(),
            photo: photoBase64 || null,
            protein_g: recognitionData.nutrition?.protein_g || 0,
            carbs_g: recognitionData.nutrition?.carbs_g || 0,
            fat_g: recognitionData.nutrition?.fat_g || 0,
            fiber_g: recognitionData.nutrition?.fiber_g || 0,
            category: recognitionData.category || '其他',
            confidence: recognitionData.confidence || 0,
            nutritionSource: recognitionData.nutrition?.source || null,
        });
    }

    // ========== 查询汇总方法 ==========

    /**
     * 获取今日总摄入热量
     */
    getTodayTotalCalories(userId) {
        const today = this.getTodayDate();
        const records = this.getFoodRecordsByDate(userId, today);
        return this.calculateTotalCalories(records);
    }

    /**
     * 获取所有记录按日期分组（含每日汇总）
     * @returns {Array<{date, total, records}>} 按日期倒序
     */
    getRecordsGroupedByDate(userId) {
        const records = this.getFoodRecords(userId);
        const groups = {};

        records.forEach(r => {
            if (!groups[r.date]) {
                groups[r.date] = { date: r.date, total: 0, records: [] };
            }
            groups[r.date].total += r.calories;
            groups[r.date].records.push(r);
        });

        // 按日期倒序，组内按时间倒序
        const result = Object.values(groups)
            .sort((a, b) => b.date.localeCompare(a.date));

        result.forEach(g => {
            g.records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        });

        return result;
    }

    /**
     * 获取按时间段分类的今日记录
     * @returns {{today, yesterday, earlier}}
     */
    getRecordsCategorized(userId) {
        const grouped = this.getRecordsGroupedByDate(userId);
        const today = this.getTodayDate();
        const yesterday = this._getDateOffset(-1);

        return {
            today: grouped.find(g => g.date === today) || null,
            yesterday: grouped.find(g => g.date === yesterday) || null,
            earlier: grouped.filter(g => g.date !== today && g.date !== yesterday),
            all: grouped,
        };
    }

    _getDateOffset(offsetDays) {
        const d = new Date();
        d.setDate(d.getDate() + offsetDays);
        return d.toISOString().split('T')[0];
    }

    /**
     * 删除记录（同时清理缩略图）
     */
    deleteFoodRecord(recordId) {
        const allRecords = this.getAllFoodRecords();
        const record = allRecords.find(r => r.id === recordId);

        // 清理缩略图
        if (record && record.photo && !record.photo.startsWith('data:')) {
            localStorage.removeItem(record.photo);
        }

        const filteredRecords = allRecords.filter(r => r.id !== recordId);
        localStorage.setItem(this.FOOD_RECORDS_KEY, JSON.stringify(filteredRecords));
        return { success: true };
    }

    /**
     * 迁移旧记录（补全缺失字段）
     */
    _migrateRecords() {
        const allRecords = this.getAllFoodRecords();
        let migrated = false;

        allRecords.forEach(r => {
            if (r.protein_g === undefined) { r.protein_g = 0; migrated = true; }
            if (r.carbs_g === undefined) { r.carbs_g = 0; migrated = true; }
            if (r.fat_g === undefined) { r.fat_g = 0; migrated = true; }
            if (r.fiber_g === undefined) { r.fiber_g = 0; migrated = true; }
            if (r.category === undefined) { r.category = '其他'; migrated = true; }
            if (r.confidence === undefined) { r.confidence = 0; migrated = true; }
            if (r.photoFull === undefined) { r.photoFull = r.photo || null; migrated = true; }
            if (r.updatedAt === undefined) { r.updatedAt = r.createdAt || new Date().toISOString(); migrated = true; }
        });

        if (migrated) {
            localStorage.setItem(this.FOOD_RECORDS_KEY, JSON.stringify(allRecords));
            console.log('[DB] 已迁移 ' + allRecords.length + ' 条记录到新格式');
        }
    }

    /**
     * 清理 localStorage 空间（删除旧缩略图的孤立引用）
     */
    cleanupStorage() {
        const allRecords = this.getAllFoodRecords();
        const activeKeys = new Set();

        allRecords.forEach(r => {
            if (r.photo && !r.photo.startsWith('data:')) {
                activeKeys.add(r.photo);
            }
            if (r.photoFull && !r.photoFull.startsWith('data:')) {
                activeKeys.add(r.photoFull);
            }
        });

        // 扫描并清理孤立的缩略图
        let cleaned = 0;
        for (let i = localStorage.length - 1; i >= 0; i--) {
            const key = localStorage.key(i);
            if (key.startsWith(this.THUMBNAIL_PREFIX) && !activeKeys.has(key)) {
                localStorage.removeItem(key);
                cleaned++;
            }
        }

        if (cleaned > 0) {
            console.log('[DB] 已清理 ' + cleaned + ' 个孤立缩略图');
        }
        return cleaned;
    }

    // 删除饮食记录
    deleteFoodRecord(recordId) {
        const allRecords = this.getAllFoodRecords();
        const filteredRecords = allRecords.filter(r => r.id !== recordId);

        localStorage.setItem(this.FOOD_RECORDS_KEY, JSON.stringify(filteredRecords));
        return { success: true };
    }

    // 更新饮食记录
    updateFoodRecord(recordId, updates) {
        const allRecords = this.getAllFoodRecords();
        const recordIndex = allRecords.findIndex(r => r.id === recordId);

        if (recordIndex === -1) {
            return { success: false, message: '记录不存在' };
        }

        allRecords[recordIndex] = { ...allRecords[recordIndex], ...updates };
        localStorage.setItem(this.FOOD_RECORDS_KEY, JSON.stringify(allRecords));

        return { success: true, record: allRecords[recordIndex] };
    }

    // ========== 工具函数 ==========

    // 简单的密码加密（仅用于演示，实际项目应使用更安全的方法）
    simpleHash(str) {
        let hash = 0;
        for (let i = 0; i < str.length; i++) {
            const char = str.charCodeAt(i);
            hash = ((hash << 5) - hash) + char;
            hash = hash & hash; // Convert to 32bit integer
        }
        return hash.toString(36);
    }

    // 获取今天的日期 (YYYY-MM-DD)
    getTodayDate() {
        const today = new Date();
        return today.toISOString().split('T')[0];
    }

    // 获取当前时间 (HH:MM)
    getCurrentTime() {
        const now = new Date();
        const hours = String(now.getHours()).padStart(2, '0');
        const minutes = String(now.getMinutes()).padStart(2, '0');
        return `${hours}:${minutes}`;
    }

    // 计算总卡路里
    calculateTotalCalories(records) {
        return records.reduce((total, record) => total + record.calories, 0);
    }

    // ========== 每日目标相关操作 ==========

    // 获取用户的每日卡路里目标
    getDailyGoal(userId) {
        const key = `mint_health_goal_${userId}`;
        const goal = localStorage.getItem(key);
        return goal ? parseInt(goal) : 2000; // 默认目标 2000 千卡
    }

    // 设置用户的每日卡路里目标
    setDailyGoal(userId, goal) {
        const key = `mint_health_goal_${userId}`;
        localStorage.setItem(key, goal.toString());
        return { success: true, goal: goal };
    }

    // 获取过去N天的饮食记录（按日期分组）
    getRecordsForLastNDays(userId, days) {
        const allRecords = this.getFoodRecords(userId);
        const result = {};

        // 生成过去N天的日期列表
        for (let i = days - 1; i >= 0; i--) {
            const date = new Date();
            date.setDate(date.getDate() - i);
            const dateStr = date.toISOString().split('T')[0];
            result[dateStr] = [];
        }

        // 将记录分配到对应日期
        allRecords.forEach(record => {
            if (result.hasOwnProperty(record.date)) {
                result[record.date].push(record);
            }
        });

        return result;
    }

    // ========== 运动记录相关操作 ==========

    // 获取所有运动记录
    getAllExerciseRecords() {
        const records = localStorage.getItem(this.EXERCISE_RECORDS_KEY);
        return JSON.parse(records) || [];
    }

    // 获取当前用户的运动记录
    getExerciseRecords(userId) {
        const allRecords = this.getAllExerciseRecords();
        return allRecords.filter(r => r.userId === userId);
    }

    // 获取指定日期的运动记录
    getExerciseRecordsByDate(userId, date) {
        const records = this.getExerciseRecords(userId);
        return records.filter(r => r.date === date);
    }

    // 添加运动记录
    addExerciseRecord(userId, exerciseData) {
        const allRecords = this.getAllExerciseRecords();

        const newRecord = {
            id: 'exercise_' + Date.now(),
            userId: userId,
            exerciseName: exerciseData.exerciseName,
            duration: parseInt(exerciseData.duration),
            caloriesBurned: parseFloat(exerciseData.caloriesBurned),
            intensity: exerciseData.intensity || 'medium',
            notes: exerciseData.notes || '',
            date: exerciseData.date || this.getTodayDate(),
            time: exerciseData.time || this.getCurrentTime(),
            createdAt: new Date().toISOString()
        };

        allRecords.push(newRecord);
        localStorage.setItem(this.EXERCISE_RECORDS_KEY, JSON.stringify(allRecords));

        return { success: true, record: newRecord };
    }

    // 删除运动记录
    deleteExerciseRecord(recordId) {
        const allRecords = this.getAllExerciseRecords();
        const filteredRecords = allRecords.filter(r => r.id !== recordId);

        localStorage.setItem(this.EXERCISE_RECORDS_KEY, JSON.stringify(filteredRecords));
        return { success: true };
    }

    // 计算总消耗卡路里
    calculateTotalBurned(records) {
        return records.reduce((total, record) => total + record.caloriesBurned, 0);
    }

    // 获取过去N天的运动记录（按日期分组）
    getExerciseRecordsForLastNDays(userId, days) {
        const allRecords = this.getExerciseRecords(userId);
        const result = {};

        // 生成过去N天的日期列表
        for (let i = days - 1; i >= 0; i--) {
            const date = new Date();
            date.setDate(date.getDate() - i);
            const dateStr = date.toISOString().split('T')[0];
            result[dateStr] = [];
        }

        // 将记录分配到对应日期
        allRecords.forEach(record => {
            if (result.hasOwnProperty(record.date)) {
                result[record.date].push(record);
            }
        });

        return result;
    }
}

// 导出全局数据库单例
export const db = new Database();
