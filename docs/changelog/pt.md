Notas da versão: V1.3.0

Principais mudanças

* Adicionada uma terceira forma de abrir: «barra lateral direita»
* Adicionada uma barra lateral desenhada pelo próprio plugin, alternável a qualquer momento, com suporte a exibição em árvore de pastas
* Guia de uso na primeira utilização
* A barra de detalhes ganha o formato «cartão», que pode ser arrastado e redimensionado
* Algumas correções de compatibilidade com a versão 0.3.0-rc.1, mantendo ainda o suporte à versão antiga 0.2.2

Detalhes

Novidades

* Ancoragem na barra direita (Configurações → Forma de abrir → Barra direita)
* Barra lateral da árvore de sessões: a sessão atual e as suas superiores são marcadas com fundos de tonalidades diferentes; o espaço de trabalho e as pastas fixadas têm cada um o seu ícone; o cabeçalho da árvore mantém o botão para voltar à barra lateral nativa, além do menu de visualizações do próprio host (árvore de sessões / lista simples, arquivo oculto / tudo / apenas arquivados)
* Guia de seis passos para a primeira utilização: boas-vindas, forma de abrir predefinida, localização da entrada, barra lateral, como alternar
* Dois estados da barra de detalhes: coluna e cartão. O cartão pode ser arrastado e redimensionado; a posição e o tamanho são gravados no layout

Melhorias

* «Mostrar no Explorador» já não inicia powershell a frio de cada vez, passando a usar um processo residente já pré-aquecido
* A dependência do plugin em relação ao host torna-se mais suave: os serviços obrigatórios ficam reduzidos a slots, locale, uiWorkspace, uiSession; shortcuts, sessions, hostBridge, sidebarRight e afins passam a ser detetados

Correções

* O problema de renomear uma sessão devolver sempre 400: «assertStandalone is not defined»
* Mover uma sessão dava move-rollback-failed
* As sessões na reciclagem perdiam o nome depois de restauradas
* A janela independente não abria: a rota passa a ser declarada como anónima
* As pastas com nomes duplicados numerados usavam «（1）» de largura total, o que fica estranho na interface em inglês; unifica-se para ASCII « (1)»
