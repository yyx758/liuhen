import { createRouter, createWebHistory } from 'vue-router'
import { auth, loadCurrentUser, safeRedirect } from './auth'
import HomePage from './views/HomePage.vue'
import ChatPage from './views/ChatPage.vue'
import CalendarPage from './views/CalendarPage.vue'
import TasksPage from './views/TasksPage.vue'
import AuditPage from './views/AuditPage.vue'
import LoginPage from './views/LoginPage.vue'
import PasswordPage from './views/PasswordPage.vue'
import RegisterPage from './views/RegisterPage.vue'
import ForgotPasswordPage from './views/ForgotPasswordPage.vue'
import AccountPage from './views/AccountPage.vue'
import AdminPage from './views/AdminPage.vue'

declare module 'vue-router' {
  interface RouteMeta {
    /** 不需要登录即可访问。 */
    public?: boolean
    /** 独立页面布局：不显示顶部导航、页脚和全局弹层。 */
    bare?: boolean
    /** 只有管理员能访问。 */
    admin?: boolean
    /** 全宽工作区（资料库）：不限制最大宽度、不显示页脚，主区占满顶栏以下的高度。 */
    workspace?: boolean
  }
}

export const PASSWORD_PATH = '/account/password'

export const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: '/login', component: LoginPage, meta: { public: true, bare: true } },
    { path: '/register', component: RegisterPage, meta: { public: true, bare: true } },
    { path: '/forgot-password', component: ForgotPasswordPage, meta: { public: true, bare: true } },
    { path: PASSWORD_PATH, component: PasswordPage, meta: { bare: true } },
    { path: '/account', component: AccountPage },
    { path: '/admin', component: AdminPage, meta: { admin: true } },
    { path: '/', component: HomePage },
    { path: '/chat', component: ChatPage },
    { path: '/calendar', component: CalendarPage },
    { path: '/tasks', component: TasksPage },
    // 资料库按需加载：这些页面导入 libraryActions.ts，它要用 router 跳转，静态导入会形成循环；
    // 第 3 部分的编辑器也较大，不放进首屏。
    {
      path: '/library', component: () => import('./views/library/LibraryLayout.vue'), meta: { workspace: true },
      children: [
        { path: '', component: () => import('./views/library/LibraryHome.vue') },
        { path: 'category/:name', component: () => import('./views/library/LibraryCategory.vue') },
        { path: 'uncategorized', component: () => import('./views/library/LibraryCategory.vue') },
        { path: 'search', component: () => import('./views/library/LibrarySearch.vue') },
        // new 是新建页：与文档页同一个组件实例，第一次保存后 replace 成 /library/:id，不重新挂载编辑器（spec 3.6）
        { path: ':id(\\d+|new)', component: () => import('./views/DocumentPage.vue') },
      ],
    },
    { path: '/history', component: AuditPage },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})

router.beforeEach(async to => {
  if (!auth.checked) await loadCurrentUser()
  const user = auth.user
  if (!user) {
    if (to.meta.public) return true
    return { path: '/login', query: to.fullPath === '/' ? {} : { redirect: to.fullPath } }
  }
  // 管理员重置密码后，改完密码之前只能停留在改密页。
  if (user.must_change_password && to.path !== PASSWORD_PATH) return PASSWORD_PATH
  if (to.path === '/login') return safeRedirect(to.query.redirect)
  if (to.path === '/register' || to.path === '/forgot-password') return '/'
  // 后端仍会对 /admin/* 校验角色，这里只是不让普通用户看到空页面。
  if (to.meta.admin && user.role !== 'admin') return '/'
  return true
})
