<template>
  <section class="page-container pt-6 mb-6">
    <div class="bg-white shadow-lg rounded-lg p-4">
      <img src="/img/test_banniere_1.webp" alt="" class="w-full h-32 sm:h-44 object-cover rounded-lg" />
      <div class="py-8 text-center">
        <p class="text-gray-600 text-lg mb-4">Bienvenue sur le site Internet de la</p>
        <img src="/img/Logo_veaf.webp" alt="" class="mx-auto mb-4 h-16 md:h-20" />
        <h1 class="text-3xl md:text-4xl font-bold text-gray-900">Virtual European Air Force</h1>
        <p class="text-gray-700 text-lg mt-4 max-w-2xl mx-auto">
          Escadron francophone de simulation de vol, sur DCS World et Falcon BMS. Nos serveurs publics sont ouverts à
          tous.
        </p>
        <div class="flex flex-wrap justify-center gap-3 mt-6">
          <RouterLink :to="{ name: 'discord-voice' }" class="btn-primary">
            <i class="fa-brands fa-discord mr-1"></i>Nous rejoindre
          </RouterLink>
          <!-- a page of the site's CMS, published from VEAF-Servers -->
          <RouterLink to="/aide/debuter" class="btn-secondary">
            <i class="fa-solid fa-plane mr-1"></i>Débuter sur nos serveurs
          </RouterLink>
          <RouterLink :to="{ name: 'calendar' }" class="btn-secondary">
            <i class="fa-solid fa-calendar-days mr-1"></i>Voir le calendrier
          </RouterLink>
        </div>
      </div>
    </div>
  </section>
</template>
