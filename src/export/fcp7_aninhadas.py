"""Leitura do .xml do Premiere (FCP7) com as sequências aninhadas e o que está desligado.

O adaptador `otio_fcp_adapter` lê as pistas da sequência principal dentro de `<media>`,
mas nas aninhadas procura direto no `<sequence>`: não acha nenhuma e devolve um Stack
vazio. Ele também guarda o `<enabled>` de clipe e pista só como metadado, e tudo entrava
ligado. Aqui o leitor dele é estendido, sem alterar o pacote instalado.

Só é importado onde o `opentimelineio` existe (worker do venv 3.12 ou o próprio processo).
"""
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import List, Set, Tuple

from opentimelineio import adapters, schema

# O adaptador usa import relativo ao OTIO: só carrega como plugin, não com `import` direto.
_fcp_xml = adapters.from_name("fcp_xml").module()

_MAX_ANINHAMENTO = 8  # igual ao de otio_import.py, que não lê além disso


def _desligado(elemento: ET.Element) -> bool:
    return (elemento.findtext("./enabled") or "").strip().lower() == "false"


class _Leitor(_fcp_xml.FCP7XMLParser):
    def __init__(self, raiz: ET.Element):
        super().__init__(raiz)
        self._abertas: List[ET.Element] = []       # sequências aninhadas em leitura, de fora para dentro
        self._sons_lidos: List[Set[Tuple]] = [set()]  # um conjunto por sequência em leitura
        # A citação só traz o id. Se ela vier antes da definição, o adaptador ficaria com a vazia.
        for sequencia in raiz.iter("sequence"):
            if sequencia.get("id") and sequencia.find("./media") is not None:
                self._id_map.setdefault(sequencia.get("id"), sequencia)

    def timeline_for_sequence(self, sequence_element, context):
        self._abertas, self._sons_lidos = [sequence_element], [set()]
        return super().timeline_for_sequence(sequence_element, context)

    def stack_for_element(self, element, context):
        if element.tag != "sequence":
            return super().stack_for_element(element, context)
        media = self._derefed_element(element.find("./media"))
        # Sequência que se contém pararia aqui em recursão infinita: fica vazia, como espaço.
        if media is None or element in self._abertas or len(self._abertas) > _MAX_ANINHAMENTO:
            return schema.Stack(name=element.findtext("./name") or "")
        self._abertas.append(element)
        self._sons_lidos.append(set())
        try:
            pilha = super().stack_for_element(media, context.context_pushing_element(element))
        finally:
            self._abertas.pop()
            self._sons_lidos.pop()
        pilha.name = element.findtext("./name") or ""
        pilha.markers.extend(_fcp_xml.markers_from_element(element, context))
        return pilha

    def track_for_element(self, track_element, track_kind, context):
        pista = super().track_for_element(track_element, track_kind, context)
        elementos = [e for e in track_element if e.tag in ("clipitem", "generatoritem", "transitionitem")]
        itens = [i for i, item in enumerate(pista) if not isinstance(item, schema.Gap)]
        for posicao, elemento in zip(itens, elementos):
            item, elemento = pista[posicao], self._derefed_element(elemento)
            aninhada = isinstance(item, schema.Stack)
            if aninhada and track_kind == schema.TrackKind.Audio and self._som_repetido(pista, posicao, elemento):
                pista[posicao] = schema.Gap(source_range=item.source_range)
                continue
            # O que está desligado na origem não pode aparecer por cima do resto.
            if _desligado(track_element) or _desligado(elemento):
                for clipe in item.find_clips() if aninhada else [item]:
                    if isinstance(clipe, schema.Clip):
                        clipe.enabled = False
        return pista

    def _som_repetido(self, pista: schema.Track, posicao: int, elemento: ET.Element) -> bool:
        """Cada canal da sequência aninhada é um clipe que a cita; abrir todos somaria o mesmo som."""
        sequencia = self._derefed_element(elemento.find("./sequence"))
        lugar, trecho = pista.range_of_child_at_index(posicao), pista[posicao].source_range
        chave = (id(sequencia), *(round(t.to_seconds(), 4) for t in (lugar.start_time, lugar.duration, trecho.start_time)))
        if chave in self._sons_lidos[-1]:
            return True
        self._sons_lidos[-1].add(chave)
        return False


def ler_xml_fcp7(caminho: Path):
    """Timeline do OTIO (ou coleção, se o arquivo tiver várias sequências principais)."""
    leitor = _Leitor(ET.parse(caminho).getroot())
    sequencias = leitor.top_level_sequences()
    if not sequencias:
        raise ValueError("No top-level sequences found")
    return sequencias[0] if len(sequencias) == 1 else schema.SerializableCollection(name="Sequences", children=sequencias)
