// @vitest-environment happy-dom
// A Discord login that matches no account asks before one is created.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import DiscordCallbackView from '@/views/DiscordCallbackView.vue'

const push = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ push }), useRoute: () => ({ query: { code: 'c', state: 's' } }) }))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
const auth = { completeDiscord: vi.fn(), discordSignup: vi.fn(), discordSignupLink: vi.fn() }
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))

const session = { intent: 'login', access_token: 'jwt', signup_token: null, password_removed: false, discord: 'Alpha' }

async function mountView() {
  const wrapper = mount(DiscordCallbackView, { global: { stubs: { RouterLink: RouterLinkStub } } })
  await flushPromises()
  return wrapper
}

describe('DiscordCallbackView', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    sessionStorage.clear()
  })

  it('logs a known account in without a question', async () => {
    auth.completeDiscord.mockResolvedValue(session)
    const wrapper = await mountView()
    expect(wrapper.find('[data-test="signup"]').exists()).toBe(false)
    expect(push).toHaveBeenCalledWith('/')
  })

  it('creates an account only when asked to', async () => {
    // GIVEN
    auth.completeDiscord.mockResolvedValue({ ...session, access_token: null, signup_token: 'tok' })
    auth.discordSignup.mockResolvedValue({ ...session, created: true })
    const wrapper = await mountView()
    expect(wrapper.text()).toContain('Avez-vous déjà un compte')
    expect(auth.discordSignup).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()

    // WHEN
    await wrapper.find('[data-test="create"]').trigger('click')
    await flushPromises()

    // THEN
    expect(auth.discordSignup).toHaveBeenCalledWith('tok')
    expect(push).toHaveBeenCalledWith('/')
  })

  it('links an existing account, and lets a mistyped password be tried again', async () => {
    // GIVEN
    auth.completeDiscord.mockResolvedValue({ ...session, access_token: null, signup_token: 'tok' })
    auth.discordSignupLink.mockRejectedValueOnce(new Error('400')).mockResolvedValueOnce(session)
    const wrapper = await mountView()
    await wrapper.find('[data-test="has-account"]').trigger('click')
    await wrapper.find('#signup-email').setValue('old@veaf.org')
    await wrapper.find('#signup-password').setValue('secret')

    // WHEN
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(toast.error).toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    // THEN
    expect(auth.discordSignupLink).toHaveBeenLastCalledWith('tok', 'old@veaf.org', 'secret')
    expect(push).toHaveBeenCalledWith('/')
  })
})
