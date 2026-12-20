import { createRouter, createWebHistory } from 'vue-router'
import BoardView from '../views/BoardView.vue'

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'board', component: BoardView },
    { path: '/memos', name: 'memos', component: BoardView },
  ],
})
