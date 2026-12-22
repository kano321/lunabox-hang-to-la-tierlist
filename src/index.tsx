import type { Context } from 'lunabox'
import { createStore } from './store'
import { createDetailTab, createTierBoardPage, registerQuickRank } from './TierBoardPage'

export function apply(ctx: Context) {
  const store = createStore(ctx)
  const deps = { ctx, store }

  ctx.ui.slot('sidebar.page', {
    id: 'tierlist',
    title: ctx.i18n.t('plugin.title'),
    icon: 'trophy',
    render: createTierBoardPage(deps),
  })

  ctx.ui.slot('game.detail.tab', {
    id: 'tierlist',
    title: ctx.i18n.t('detail.title'),
    icon: 'trophy-outline',
    render: createDetailTab(deps),
  })

  registerQuickRank(deps)

  ctx.i18n.onChange(() => store.refresh())
}
