<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { useToast } from '@/composables/useToast'
import type { DiscordCallbackResponse } from '@/types/api'

const auth = useAuthStore()
const router = useRouter()
const route = useRoute()
const toast = useToast()

const loading = ref(true)
const error = ref('')

// Set by the profile "Lier mon Discord" button: only used to know where to go back when the call fails
// (the backend reads the real intent from its own OAuth state).
const isLink = sessionStorage.getItem('discord_intent') === 'link'
sessionStorage.removeItem('discord_intent')
const fallbackRoute = isLink ? '/profile' : '/login'

function fail(message: string) {
  error.value = message
  loading.value = false
  setTimeout(() => router.push(fallbackRoute), 3000)
}

// No account matches this Discord: nothing is created before the person says whether they already have one
const signupToken = ref('')
const discordName = ref('')
const hasAccount = ref(false)
const email = ref('')
const password = ref('')
const busy = ref(false)

function enter(result: DiscordCallbackResponse) {
  toast.success('Connexion réussie')
  if (result.password_removed) {
    toast.info(
      'Votre Discord est maintenant lié à votre compte du site. Par sécurité, son ancien mot de passe a été supprimé : '
        + 'connectez-vous avec Discord, ou choisissez un nouveau mot de passe avec « Mot de passe oublié ».',
      20000,
    )
  }
  const redirect = sessionStorage.getItem('discord_redirect') || '/'
  sessionStorage.removeItem('discord_redirect')
  router.push(redirect)
}

async function answer(call: () => Promise<DiscordCallbackResponse>) {
  if (busy.value) return
  busy.value = true
  try {
    enter(await call())
  } catch (e: unknown) {
    toast.error(e)
  } finally {
    busy.value = false
  }
}

const createAccount = () => answer(() => auth.discordSignup(signupToken.value))
const linkAccount = () => answer(() => auth.discordSignupLink(signupToken.value, email.value, password.value))

onMounted(async () => {
  const code = route.query.code as string
  const state = route.query.state as string

  if (!code || !state) {
    fail(isLink ? 'Liaison Discord annulée. Redirection...' : 'Paramètres de connexion Discord manquants.')
    return
  }

  try {
    const result = await auth.completeDiscord(code, state)
    if (result.intent === 'link') {
      toast.success(`Votre Discord ${result.discord ?? ''} est lié à votre compte`)
      router.push('/profile')
      return
    }

    if (result.signup_token) {
      signupToken.value = result.signup_token
      discordName.value = result.discord ?? ''
      loading.value = false
      return
    }
    enter(result)
  } catch (e: unknown) {
    toast.error(e)
    fail(isLink ? 'La liaison de votre Discord a échoué. Redirection...' : 'La connexion via Discord a échoué. Redirection...')
  }
})
</script>

<template>
  <div class="max-w-md mx-auto mt-16">
    <div class="card text-center py-12">
      <i class="fa-brands fa-discord text-5xl mb-4" style="color: #5865F2;"></i>
      <p v-if="loading" class="text-gray-600">
        {{ isLink ? 'Liaison de votre Discord en cours...' : 'Connexion via Discord en cours...' }}
      </p>
      <p v-if="error" class="text-red-600">{{ error }}</p>

      <div v-if="signupToken" data-test="signup" class="text-left px-4">
        <h1 class="text-xl font-semibold text-center mb-3">Avez-vous déjà un compte sur ce site ?</h1>
        <p class="text-gray-600 mb-4">
          Aucun compte n'est lié à votre Discord {{ discordName }}. Si vous en avez déjà un, même ancien ou avec une
          autre adresse e-mail, liez-le : vous gardez votre historique.
        </p>

        <div v-if="!hasAccount" class="flex flex-col gap-3">
          <button type="button" class="btn-primary" data-test="has-account" :disabled="busy" @click="hasAccount = true">
            <i class="fa-solid fa-link mr-1"></i>Oui, lier mon compte
          </button>
          <button type="button" class="btn-secondary" data-test="create" :disabled="busy" @click="createAccount">
            <i class="fa-solid fa-user-plus mr-1"></i>Non, créer un compte
          </button>
        </div>

        <form v-else class="space-y-4" @submit.prevent="linkAccount">
          <div>
            <label class="label" for="signup-email">E-mail de votre compte</label>
            <input id="signup-email" v-model="email" type="email" class="input" autocomplete="username" required />
          </div>
          <div>
            <label class="label" for="signup-password">Mot de passe</label>
            <input
              id="signup-password"
              v-model="password"
              type="password"
              class="input"
              autocomplete="current-password"
              required
            />
          </div>
          <div class="flex justify-between gap-3">
            <button type="button" class="btn-secondary" :disabled="busy" @click="hasAccount = false">
              <i class="fa-solid fa-arrow-left mr-1"></i>Retour
            </button>
            <button type="submit" class="btn-primary" :disabled="busy">
              <i class="fa-solid fa-link mr-1"></i>Lier et me connecter
            </button>
          </div>
          <p class="text-sm text-gray-600">
            Mot de passe perdu ?
            <RouterLink to="/reset-password" class="text-veaf-600 hover:text-veaf-800">Choisissez-en un nouveau</RouterLink>,
            puis reconnectez-vous avec Discord. Adresse e-mail perdue ? Demandez à un administrateur, sans créer de
            second compte.
          </p>
        </form>
      </div>
    </div>
  </div>
</template>
