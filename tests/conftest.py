"""Os testes não gastam o crédito do usuário: a chave do Google do .env fica fora deles.

Vazia (e não ausente) porque load_dotenv() não sobrescreve variável que já existe.
"""
import os

os.environ["GEMINI_API_KEY"] = ""
