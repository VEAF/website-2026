import axios from 'axios'
import { loginPath } from '@/utils/loginPath'

// The first refused call decides where to go: a later one has no token left, and would hide that a session ended
let leaving = false
// the browser's « back » may show this very page again, as it was left
window.addEventListener('pageshow', () => (leaving = false))

const apiClient = axios.create({
  baseURL: '/api',
  headers: {
    'Content-Type': 'application/json',
  },
})

// Request interceptor: attach JWT + handle FormData
apiClient.interceptors.request.use((config) => {
  const token = localStorage.getItem('access_token')
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  if (config.data instanceof FormData) {
    delete config.headers['Content-Type']
  }
  return config
})

// Response interceptor: handle 401 with token refresh
apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config

    // a 401 to a sign-in is the answer to a wrong password, not a session that ended
    if (error.response?.status === 401 && !originalRequest._retry && originalRequest.url !== '/auth/login') {
      originalRequest._retry = true

      try {
        const { data } = await axios.post('/api/auth/refresh')
        localStorage.setItem('access_token', data.access_token)
        originalRequest.headers.Authorization = `Bearer ${data.access_token}`
        return apiClient(originalRequest)
      } catch {
        localStorage.removeItem('access_token')
        // already there: reloading the page would only empty its form
        if (!leaving && window.location.pathname !== '/login') {
          leaving = true
          window.location.href = loginPath(window.location, !!originalRequest.headers.Authorization)
        }
        return Promise.reject(error)
      }
    }

    return Promise.reject(error)
  }
)

export default apiClient
