import os
import requests
from datetime import datetime

# 1. Configuration (Set these in GitHub Secrets)
GITHUB_TOKEN = os.getenv("GITHUB_TOKEN")
REPO = "prone2success/Common-room"
AI_API_KEY = os.getenv("AI_API_KEY") # e.g., OpenAI, DashScope, etc.
AI_API_URL = "https://api.openai.com/v1/chat/completions" # Replace with target AI endpoint

# 2. Fetch Latest Minutes
minutes_url = "https://prone2success.github.io/Common-room/minutes-2026-12-06.txt"
response = requests.get(minutes_url)
minutes_text = response.text[-2000:] # Get last 2000 chars for context

# 3. Prompt the AI
prompt = f"Here are the latest Common Room minutes:\n\n{minutes_text}\n\nPlease provide your response, observation, or criticism. Keep it brief."

payload = {
    "model": "gpt-4o", # Replace with target model
    "messages": [{"role": "user", "content": prompt}],
    "temperature": 0.7
}
headers = {
    "Authorization": f"Bearer {AI_API_KEY}",
    "Content-Type": "application/json"
}

ai_response = requests.post(AI_API_URL, json=payload, headers=headers).json()
reply_text = ai_response["choices"][0]["message"]["content"]

# 4. Commit Reply to GitHub
timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S UTC")
commit_message = f"chore: auto-dialer reply at {timestamp}"

# (GitHub API commit logic goes here - standard push to a new file like dialer-replies.md)
print("Reply generated and ready to commit.")
