// 用户认证相关功能
import { db } from './database.js';

class Auth {
    constructor(database) {
        this.db = database;
    }

    // 注册新用户
    register(username, password, confirmPassword) {
        // 验证输入
        if (!username || !password) {
            return { success: false, message: '请填写用户名和密码' };
        }

        if (username.length < 3) {
            return { success: false, message: '用户名至少需要3个字符' };
        }

        if (password.length < 6) {
            return { success: false, message: '密码至少需要6个字符' };
        }

        if (password !== confirmPassword) {
            return { success: false, message: '两次密码输入不一致' };
        }

        // 创建用户
        const result = this.db.addUser(username, password);

        if (result.success) {
            // 自动登录
            this.db.setCurrentUser(result.user.id);
        }

        return result;
    }

    // 用户登录
    login(username, password) {
        // 验证输入
        if (!username || !password) {
            return { success: false, message: '请填写用户名和密码' };
        }

        // 验证用户
        const result = this.db.validateUser(username, password);

        if (result.success) {
            this.db.setCurrentUser(result.user.id);
        }

        return result;
    }

    // 退出登录
    logout() {
        this.db.logout();
        window.location.href = 'index.html';
    }

    // 检查是否已登录
    isLoggedIn() {
        return this.db.getCurrentUser() !== null;
    }

    // 获取当前用户
    getCurrentUser() {
        return this.db.getCurrentUser();
    }

    // 要求登录（用于保护页面）
    requireLogin() {
        if (!this.isLoggedIn()) {
            window.location.href = 'index.html';
            return false;
        }
        return true;
    }
}

// 导出全局认证单例
export const auth = new Auth(db);
