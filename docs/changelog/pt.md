Notas da versão: V1.5.0

Certifique-se de que o DSH esteja na versão 0.4.0-rc.1 ou superior. Forçar a instalação em uma versão mais antiga do DSH pode causar mau funcionamento de alguns recursos.

Principais mudanças

* A pesquisa recebe uma grande atualização e resultados mais claros: na barra lateral, as correspondências no conteúdo de uma sessão permitem saltar diretamente para o ponto indicado. Agora é possível pesquisar de forma combinada pastas, áreas de trabalho, conteúdo das sessões, títulos de sessão, notas, tags e caminhos das áreas de trabalho; o conteúdo das sessões agora usa o índice oficial do DSH (requer DSH 0.4.0-rc.1 ou posterior)
* A exclusão adiciona «Excluir diretamente» para pular a lixeira; a exclusão permanente é feita pela API oficial do DSH (requer 0.4.1-alpha.2 ou posterior; a adaptação já foi feita antecipadamente e mantém a compatibilidade com a 0.4.0)
* Ajustes de interface em vários pontos para alinhar ao estilo oficial
* Algumas interfaces passam a usar chamadas oficiais, removendo a compatibilidade com versões antigas

Detalhes

Novidades

* A caixa de confirmação de exclusão adiciona a caixa de seleção «Excluir diretamente»
* Configurações › Menu de contexto da sessão adiciona a opção “Ocultar o botão «Excluir» oficial do DSH”, ativada por padrão (requer DSH 0.4.1-alpha.2 ou posterior); ela oculta o botão oficial Excluir no menu de contexto de sessão do DSH
* Os resultados de pesquisa de sessões adicionam cartões na barra lateral que permitem saltar para um ponto específico da sessão e marcá-lo com um piscar
* As entradas do plugin «Mostrar no explorador de sessões» e «Excluir» no menu de contexto de sessão do DSH passam a usar os itens nativos do anfitrião, posicionadas depois de «Arquivar» e reutilizando os estilos e a navegação por teclado do anfitrião; versões antigas do DSH voltam aos espaços originais
* As confirmações e avisos de exclusão passam a usar os diálogos nativos Modal / de confirmação de risco do DSH; quando o anfitrião não os oferece, são usados os diálogos do próprio plugin

Melhorias

* A pesquisa de conteúdo é fornecida pelo índice oficial do DSH: trechos e realces são exibidos e, enquanto o índice é completado, os resultados já disponíveis aparecem primeiro e a busca continua automaticamente; o antigo interruptor de índice, as ações de reconstrução e limpeza nas configurações e o cache do índice de conteúdo do plugin são removidos
* Abrir uma pasta, uma área de trabalho ou um atalho de diretório na pesquisa do painel flutuante limpa o termo de busca e entra no local correspondente
* Clicar em um resultado de pasta ou de área de trabalho na pesquisa da barra lateral volta à árvore, expande o caminho e focaliza o destino
* Mover entre áreas de trabalho altera apenas o vínculo com a área de trabalho e deixa o arquivo da sessão no lugar; copiar cria uma nova sessão pela interface oficial de fork e leva as anotações do plugin para a nova sessão
* Os resultados da exclusão em lote e do esvaziamento da lixeira listam o erro de cada sessão que falhou e avisam separadamente sobre notas ou atalhos do plugin que não puderam ser limpos
* O catálogo de modelos dos campos de IA agora é lido do serviço LLM público do DSH, removendo dependências de várias interfaces privadas do anfitrião

Correções

* Corrigida a atualização atrasada após fixar ou arquivar na barra lateral
* Corrigido o problema que impedia mover sessões entre áreas de trabalho diferentes com o mesmo caminho
