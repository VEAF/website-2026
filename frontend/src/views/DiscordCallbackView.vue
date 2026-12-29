<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { useToast } from '@/composables/useToast'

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

    toast.success('Connexion réussie')
    if (result.created) {
      toast.info(
        "Un nouveau compte vient d'être créé avec votre Discord. Si vous aviez déjà un compte sur le site, "
          + 'déconnectez-vous, connectez-vous avec votre mot de passe et liez votre Discord depuis votre profil.',
        20000,
      )
    }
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
    </div>
  </div>
</template>
