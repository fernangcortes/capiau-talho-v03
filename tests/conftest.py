"""Os testes não gastam o crédito do usuário: as chaves do Google e da DeepSeek ficam fora deles.

Vazias (e não ausentes) porque load_dotenv() não sobrescreve variável que já existe.
"""
import os

os.environ["GEMINI_API_KEY"] = ""
os.environ["DEEPSEEK_API_KEY"] = ""

from src.services import nomes_sync  # noqa: E402

# Nomear um rosto num teste não pode chamar a IA 20 s depois, em segundo plano
nomes_sync.ESPERA_S = 3600.0
