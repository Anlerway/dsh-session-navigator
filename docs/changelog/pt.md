Notas da versão: V1.3.1

Principais mudanças

* A conversa agora tem uma barra de abas acima; ela começa funcionando como abas do navegador, o que facilita alternar entre sessões e também mostra se uma sessão está em execução

* O painel sobreposto pode ser redimensionado arrastando as bordas e os cantos, e maximizado com um clique

* A busca na barra lateral agora encontra pastas e áreas de trabalho, não apenas sessões

* As linhas de pastas e áreas de trabalho mostram o horário da sessão mais recente

* A guia de primeira utilização ganhou uma seção sobre a barra de abas

* Os papéis de parede da janela independente agora podem ler diretamente os papéis de parede do Wallpaper Engine deste PC, e a reprodução recebeu várias otimizações

* «Tamanho em disco» ganhou uma barra segmentada colorida e uma legenda por tipo, e a limpeza de cache e a migração de dados também foram aprimoradas

Detalhes

Novidades

* Barra de abas (desligada por padrão): mostra as sessões usadas recentemente (modo «Usadas recentemente») ou as abertas nesta janela (modo «Abertas nesta janela»); um ponto que pulsa devagar indica execução, um piscar laranja rápido indica espera por aprovação, e verde indica concluída

* A guia de primeira utilização tem uma etapa sobre a barra de abas, onde você pode ativá-la na hora; quem concluiu a guia da 1.3.0 recebe esta etapa

* Redimensionamento manual do painel: dá para arrastar as oito bordas e cantos, arrastar a barra de título para mover o painel e usar o botão da barra de título para maximizar; clique duplo restaura o tamanho padrão e, maximizado, o tamanho anterior

* A busca na barra lateral agora cobre pastas, áreas de trabalho e atalhos: pastas e áreas de trabalho correspondem por nome ou caminho, um atalho pelo destino, e uma sessão encontrada mantém as pastas superiores nos resultados

* Fonte de papéis de parede do Wallpaper Engine: não depende mais do plugin dsh-plugin-wallpaper-engine; no Windows, lê diretamente a biblioteca local do Wallpaper Engine. Por padrão, acompanha o papel de parede exibido no momento pelo aplicativo, e também é possível escolher livremente na barra de seleção das configurações; compatível com vídeo, cena e web

* Aprimoramento da inicialização: quando a chave de papéis de parede e o Aprimoramento da inicialização estão ativados e há um papel de parede realmente aplicado, o plugin pré-aquece a janela independente em segundo plano ao iniciar e mantém o processo em segundo plano depois de fechar a janela

* «Tamanho em disco» ganha uma barra de categorias colorida e uma legenda abaixo, mostrando o tamanho de seis categorias: Ambiente de execução, Cache, Arquivos essenciais, Lixeira, Papéis de parede e Outros

* Ao limpar o cache com a janela independente aberta ou em pré-aquecimento, é possível clicar em «Encerrar o Electron e limpar» para sair do processo da janela independente e depois excluir esse cache

* Adiciona o Ambiente de execução WebWallGL opcional, a configuração «Limite de taxa de quadros» e a opção «Pausar na bateria»

Melhorias

* Abrir a busca da barra lateral coloca o cursor direto no campo

* As linhas de pastas e áreas de trabalho mostram o horário da sessão mais recente

* O painel não tem mais os presets fixos Pequeno, Médio, Grande, Extra grande e 50%–100%, e presets antigos deixam de ser lidos: você arrasta o retângulo que quiser, e «Fixo / Porcentagem» nas configurações só decide como esse retângulo acompanha a janela

* Os novos padrões de aparência são desfoque 0, vidro fosco 40 e escurecimento 0, mais nítidos que os anteriores vidro fosco 60 e escurecimento 10; valores salvos permanecem como estão

* A linha de confirmação para migrar / restaurar o diretório de dados agora fica acima de «Tamanho em disco», para facilitar o acesso

* «Verificar atualizações» agora consulta em segundo plano no registro oficial do npm a versão publicada mais recente, sem sofrer com cotas da API do GitHub

Correções

* Abrir o painel sobreposto não pisca mais enquanto a posição e o tamanho são corrigidos

* Corrige a reversão por EBUSY na migração do diretório de dados quando o Chromium mantém arquivos como Cookies em uso

* Quando a migração falha, a reversão agora exclui o que esta tentativa já copiou para o destino, sem deixar uma cópia pela metade
