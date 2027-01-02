import axios from 'axios'
import { expiredLoginPath } from '@/utils/loginPath'

// A 401 of these is the answer to what was typed (a wrong password), not a session that ended
const ANSWERS_401 = ['/auth/login', '/auth/register']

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

    if (error.response?.status === 401 && !originalRequest._retry && !ANSWERS_401.includes(originalRequest.url)) {
      originalRequest._retry = true

      try {
        const { data } = await axios.post('/api/auth/refresh')
        localStorage.setItem('access_token', data.access_token)
        originalRequest.headers.Authorization = `Bearer ${data.access_token}`
        return apiClient(originalRequest)
      } catch {
        localStorage.removeItem('access_token')
        // already there: reloading the page would only empty its form
        if (window.location.pathname !== '/login') window.location.href = expiredLoginPath(window.location)
        return Promise.reject(error)
      }
    }

    return Promise.reject(error)
  }
)

export default apiClient
