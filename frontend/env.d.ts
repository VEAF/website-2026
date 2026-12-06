/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<object, object, unknown>
  export default component
}

import 'vue-router'

declare module 'vue-router' {
  interface RouteMeta {
    fullWidth?: boolean
    // the page fills the window alone: no site header, footer or page container
    bare?: boolean
    requiresAuth?: boolean
    requiresAdmin?: boolean
  }
}
